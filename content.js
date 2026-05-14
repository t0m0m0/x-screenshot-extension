const CUSTOM_BTN_ID = 'xsp-screenshot-btn';
document.body.setAttribute('data-xsp-loaded', 'true');
console.log('[XSP] content script loaded', location.href);

// compose モーダルとホームインラインの両方のボタンを監視
const POST_BTN_SELECTORS = '[data-testid="tweetButton"],[data-testid="tweetButtonInline"]';

function getAncestorByTestId(el, testId) {
  let cur = el.parentElement;
  while (cur && cur !== document.body) {
    if (cur.getAttribute('data-testid') === testId) return cur;
    cur = cur.parentElement;
  }
  return null;
}

// ボタンに対応する投稿コンテナを取得（自分の textarea + countdown-circle を含む最小祖先）
// 最大 12 階層まで探索し、見つからなければ null を返す（モーダルが開いているときに
// 背景にある別のコンテナと混ざらないようにするため）
function getComposeContainer(postBtn, maxLevels = 12) {
  let el = postBtn;
  for (let i = 0; i < maxLevels; i++) {
    if (!el.parentElement) return null;
    el = el.parentElement;
    if (el.querySelector('[data-testid="tweetTextarea_0"]')) {
      return el;
    }
  }
  return null;
}

// ボタンが disabled かつ 自分の compose container 内に負数カウンターがある → 文字数超過
function isOverLimit(postBtn) {
  if (!postBtn.disabled) return false;
  const container = getComposeContainer(postBtn);
  if (!container) return false;
  const counter = container.querySelector('[data-testid="countdown-circle"]');
  if (!counter) return false;
  return counter.textContent.includes('-');
}

// contenteditable（実際のテキスト入力領域）内のテキストノードを Range API で走査し、
// 文字グリフが占める最小バウンディングボックスを返す。
//
// [data-testid="tweetTextarea_0"] はアバター・バナー等を含む大きなラッパーのため、
// その中の [contenteditable="true"] を根に絞ることで編集領域だけを対象にする。
function getTextNodesRect(container) {
  // 編集領域の特定（精度の高い順にフォールバック）
  const root = container.querySelector('[data-testid="tweetTextarea_0"] [contenteditable="true"]')
            || container.querySelector('[data-testid="tweetTextarea_0"][contenteditable="true"]')
            || container.querySelector('[data-testid="tweetTextarea_0"]')
            || container;
  console.log('[XSP] root element:', root.tagName, root.getAttribute('data-testid'), root.getAttribute('contenteditable'));

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let top = Infinity, left = Infinity, bottom = -Infinity, right = -Infinity;
  let found = false;
  let node;

  while ((node = walker.nextNode())) {
    if (!node.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.width <= 0 || r.height <= 0) continue;
      found = true;
      if (r.top < top) top = r.top;
      if (r.left < left) left = r.left;
      if (r.bottom > bottom) bottom = r.bottom;
      if (r.right > right) right = r.right;
    }
  }

  if (!found) {
    console.log('[XSP] No text nodes found, falling back to root rect');
    return root.getBoundingClientRect();
  }

  const rect = { top, left, bottom, right, width: right - left, height: bottom - top };
  console.log('[XSP] text rect:', rect);
  return rect;
}

function cropScreenshot(dataURL, rect) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const dpr = window.devicePixelRatio || 1;
      const canvas = document.createElement('canvas');
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(
        img,
        rect.left * dpr, rect.top * dpr, rect.width * dpr, rect.height * dpr,
        0, 0, rect.width * dpr, rect.height * dpr
      );
      resolve(canvas.toDataURL('image/png'));
    };
    img.src = dataURL;
  });
}

function clearComposeText(container) {
  const wrapper = container.querySelector('[data-testid="tweetTextarea_0"]');
  if (!wrapper) return;
  const editable = wrapper.querySelector('[contenteditable="true"]') || wrapper;
  if (!editable.isContentEditable) return;
  editable.focus();
  document.execCommand('selectAll');
  document.execCommand('insertText', false, '');
}

function insertCustomButton(postBtn) {
  if (document.getElementById(CUSTOM_BTN_ID)) return;

  const btn = document.createElement('button');
  btn.id = CUSTOM_BTN_ID;
  btn.textContent = '📸 スクショしてポスト';
  btn.style.cssText = `
    margin-left: 8px;
    padding: 0 16px;
    height: 36px;
    border-radius: 9999px;
    border: none;
    background: rgb(29, 155, 240);
    color: #fff;
    font-size: 15px;
    font-weight: 700;
    cursor: pointer;
    font-family: inherit;
    line-height: 36px;
    white-space: nowrap;
    flex-shrink: 0;
  `;

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '撮影中...';

    try {
      const container = getComposeContainer(postBtn);
      const rect = getTextNodesRect(container);

      const response = await chrome.runtime.sendMessage({ type: 'captureScreenshot' });
      if (!response.success) throw new Error(response.error);

      const croppedDataURL = await cropScreenshot(response.dataURL, rect);

      await chrome.storage.local.set({
        pendingImage: croppedDataURL,
        pendingImageTimestamp: Date.now()
      });

      // 元のコンポーズボックスをクリア（ナビゲーション前に実行）
      clearComposeText(container);

      // 現在のタブでコンポーズモーダルを開く（SPA ナビゲーション）
      window.history.pushState(null, '', '/compose/post');
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));

      await attachPendingImage();
    } catch (err) {
      console.error('[X Screenshot Post] エラー:', err);
      alert('スクリーンショットの取得に失敗しました: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '📸 スクショしてポスト';
    }
  });

  postBtn.parentElement.insertBefore(btn, postBtn.nextSibling);
}

function removeCustomButton() {
  const btn = document.getElementById(CUSTOM_BTN_ID);
  if (btn) btn.remove();
}

// すべてのポストボタンを一度評価し、カスタムボタンの表示状態を更新する
function updateAllButtons() {
  const btns = [...document.querySelectorAll(POST_BTN_SELECTORS)];
  const overLimitBtn = btns.find(isOverLimit);
  if (overLimitBtn) {
    // すでに正しいボタンの隣に挿入されている場合は何もしない
    const existing = document.getElementById(CUSTOM_BTN_ID);
    if (existing && existing.previousElementSibling === overLimitBtn) return;
    removeCustomButton();
    insertCustomButton(overLimitBtn);
  } else {
    removeCustomButton();
  }
}

// DOM 変化と characterData 変化をまとめて一つの Observer で監視
// （countdown-circle のテキストは characterData として変化する）
let updateScheduled = false;
function scheduleUpdate() {
  if (updateScheduled) return;
  updateScheduled = true;
  requestAnimationFrame(() => {
    updateScheduled = false;
    updateAllButtons();
  });
}

const observer = new MutationObserver(scheduleUpdate);
observer.observe(document.body, {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: ['aria-disabled', 'disabled']
});

// 初回評価
updateAllButtons();

// --- 新しいタブで compose/post が開かれたとき: 保存済み画像を添付する ---

async function attachPendingImage() {
  const data = await chrome.storage.local.get(['pendingImage', 'pendingImageTimestamp']);
  if (!data.pendingImage) return;

  // 30秒以上前の画像は破棄
  if (Date.now() - (data.pendingImageTimestamp || 0) > 30000) {
    await chrome.storage.local.remove(['pendingImage', 'pendingImageTimestamp']);
    return;
  }

  // ファイル入力が現れるまで待機（最大8秒）
  const fileInput = await waitForElement(
    'input[data-testid="fileInput"], input[type="file"][accept*="image"]',
    8000
  ).catch(() => null);

  if (!fileInput) {
    console.warn('[XSP] ファイル入力が見つかりませんでした');
    return;
  }

  // メインワールドで添付処理を実行（content script の isolated world から
  // Object.defineProperty で files を設定しても React に伝わらないため）
  const resp = await chrome.runtime.sendMessage({
    type: 'attachImage',
    dataURL: data.pendingImage
  });
  if (!resp || !resp.success) {
    console.error('[XSP] 画像添付に失敗:', resp?.error);
    return;
  }

  await chrome.storage.local.remove(['pendingImage', 'pendingImageTimestamp']);
}

function waitForElement(selector, timeoutMs) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(selector);
    if (existing) return resolve(existing);

    const timer = setTimeout(() => {
      obs.disconnect();
      reject(new Error(`タイムアウト: ${selector}`));
    }, timeoutMs);

    const obs = new MutationObserver(() => {
      const el = document.querySelector(selector);
      if (el) {
        clearTimeout(timer);
        obs.disconnect();
        resolve(el);
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  });
}

// ページロード時に compose/post なら保留画像を添付（フォールバック）
if (location.pathname.startsWith('/compose/')) {
  attachPendingImage().catch(err => {
    console.error('[X Screenshot Post] 画像添付エラー:', err);
  });
}
