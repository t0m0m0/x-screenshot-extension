chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'captureScreenshot') {
    chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' })
      .then(dataURL => sendResponse({ success: true, dataURL }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
  if (message.type === 'attachImage') {
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      world: 'MAIN',
      func: attachImageInMainWorld,
      args: [message.dataURL]
    })
      .then(() => sendResponse({ success: true }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

// メインワールドで実行: file input に画像を添付して React に伝える
// X.com の CSP が data: URL への fetch をブロックするため atob で手動デコード
function attachImageInMainWorld(dataURL) {
  const [meta, base64] = dataURL.split(',');
  const mime = (meta.match(/data:([^;]+)/) || [, 'image/png'])[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const file = new File([bytes], 'screenshot.png', { type: mime });
  const dt = new DataTransfer();
  dt.items.add(file);

  // モーダルの file input を優先（最初のものがモーダル）
  const fileInput = document.querySelector('input[data-testid="fileInput"]');
  if (!fileInput) {
    console.error('[XSP] fileInput not found in main world');
    return;
  }
  Object.defineProperty(fileInput, 'files', { value: dt.files, configurable: true });
  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  fileInput.dispatchEvent(new Event('input', { bubbles: true }));
}
