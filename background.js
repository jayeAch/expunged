/**
 * Background Service Worker
 * Orchestrates TikTok comment deletion across page navigations
 */

console.log('[Expunged] Background service worker loaded');

// Tunables (ms). Lower = faster, but higher risk of TikTok rate limiting.
const CFG = {
  pollInterval: 150,        // content-script / DOM readiness polling
  navTimeout: 15000,        // max wait for tab load
  readyTimeout: 8000,       // max wait for content script after load
  inboxTimeout: 6000,       // max wait for inbox items to render
  loopDelay: 150,           // delay between loop iterations
  afterRemoveDelay: 100     // delay after removing an inbox item
};

let deletionState = {
  isActive: false,
  platform: null,
  type: null,
  username: null,
  deletedCount: 0,
  tabId: null,
  processedVideos: new Set()
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function sendToContentScript(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

// Poll until the content script answers (replaces the fixed 2s post-load wait)
async function waitForContentScript(tabId, timeout = CFG.readyTimeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const res = await sendToContentScript(tabId, { action: 'getPageType' });
      if (res && res.pageType) return true;
    } catch (e) { /* not ready yet */ }
    await sleep(CFG.pollInterval);
  }
  return false;
}

// Listener is registered BEFORE navigation so 'complete' can't be missed.
function navigateTab(tabId, url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      await waitForContentScript(tabId);
      resolve();
    };
    const listener = (updatedTabId, info) => {
      if (updatedTabId === tabId && info.status === 'complete') finish();
    };
    const timer = setTimeout(finish, CFG.navTimeout);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url });
  });
}

// Poll until inbox items render (replaces the fixed 3s wait)
async function waitForInboxItems(tabId, timeout = CFG.inboxTimeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const res = await sendToContentScript(tabId, { action: 'getInboxItems' });
      if (res && res.count > 0) return res;
    } catch (e) { /* retry */ }
    await sleep(CFG.pollInterval * 2);
  }
  return null;
}

async function orchestrateTikTokCommentDeletion(tabId) {
  console.log('[Expunged] Starting TikTok comment deletion orchestration');

  deletionState.isActive = true;
  deletionState.tabId = tabId;
  deletionState.processedVideos = new Set();

  try {
    console.log('[Expunged] Step 1: Getting username...');
    const usernameResponse = await sendToContentScript(tabId, { action: 'getUsername' });

    if (!usernameResponse.username) {
      throw new Error('Could not detect username');
    }

    deletionState.username = usernameResponse.username;
    console.log('[Expunged] Username:', deletionState.username);

    console.log('[Expunged] Step 2: Clicking Comments tab...');
    await sendToContentScript(tabId, { action: 'clickCommentsTab' });
    await waitForInboxItems(tabId);

    console.log('[Expunged] Step 3: Starting deletion loop...');
    await deletionLoop(tabId);

    console.log('[Expunged] ✅ Deletion complete!', deletionState.deletedCount, 'comments deleted');

  } catch (error) {
    console.error('[Expunged] Error in orchestration:', error);
  } finally {
    deletionState.isActive = false;
  }
}

async function deletionLoop(tabId) {
  let noItemsCount = 0;
  const maxNoItemsAttempts = 3;

  while (deletionState.isActive) {
    try {
      const pageTypeResponse = await sendToContentScript(tabId, { action: 'getPageType' });
      const pageType = pageTypeResponse.pageType;

      console.log('[Expunged] Current page type:', pageType);

      if (pageType === 'explore') {
        let inboxResponse = await sendToContentScript(tabId, { action: 'getInboxItems' });

        console.log('[Expunged] Inbox items found:', inboxResponse.count);

        if (inboxResponse.count === 0) {
          noItemsCount++;
          console.log('[Expunged] No items found, attempt:', noItemsCount);

          if (noItemsCount >= maxNoItemsAttempts) {
            console.log('[Expunged] No more items, finishing...');
            break;
          }

          // Poll instead of blind 2s sleep
          const polled = await waitForInboxItems(tabId, 2000);
          if (!polled) continue;
          inboxResponse = polled;
        }

        noItemsCount = 0;

        if (!inboxResponse.firstItemUrl) {
          console.log('[Expunged] No video URL in first item, removing it...');
          await sendToContentScript(tabId, { action: 'removeFirstInboxItem' });
          await sleep(CFG.afterRemoveDelay);
          continue;
        }

        if (deletionState.processedVideos.has(inboxResponse.firstItemUrl)) {
          console.log('[Expunged] ⏭️  Already processed this video, skipping...');
          await sendToContentScript(tabId, { action: 'removeFirstInboxItem' });
          await sleep(CFG.afterRemoveDelay);
          continue;
        }

        deletionState.processedVideos.add(inboxResponse.firstItemUrl);

        console.log('[Expunged] Navigating to video:', inboxResponse.firstItemUrl);
        await sendToContentScript(tabId, { action: 'removeFirstInboxItem' });
        await navigateTab(tabId, inboxResponse.firstItemUrl);

      } else if (pageType === 'video') {
        console.log('[Expunged] On video page, attempting to delete comment...');

        const deleteResponse = await sendToContentScript(tabId, {
          action: 'deleteComment',
          username: deletionState.username
        });

        if (deleteResponse.deleted) {
          deletionState.deletedCount++;
          console.log('[Expunged] ✅ Deleted comment #', deletionState.deletedCount);

          chrome.runtime.sendMessage({
            type: 'updateCounter',
            count: deletionState.deletedCount
          }).catch(() => {});
        } else {
          console.log('[Expunged] No comment deleted');
        }

        console.log('[Expunged] Navigating back to explore...');
        await navigateTab(tabId, 'https://www.tiktok.com/explore');
        // Inbox tab content must re-render after returning to explore
        await sendToContentScript(tabId, { action: 'clickCommentsTab' }).catch(() => {});
        await waitForInboxItems(tabId);

      } else {
        console.log('[Expunged] Unknown page type, going to explore...');
        await navigateTab(tabId, 'https://www.tiktok.com/explore');
      }

      await sleep(CFG.loopDelay);

    } catch (error) {
      console.error('[Expunged] Error in deletion loop:', error);

      try {
        await navigateTab(tabId, 'https://www.tiktok.com/explore');
      } catch (navError) {
        console.error('[Expunged] Could not recover, stopping:', navError);
        break;
      }
    }
  }

  chrome.runtime.sendMessage({
    type: 'finished',
    count: deletionState.deletedCount
  }).catch(() => {});
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[Expunged] Background received message:', message);

  if (message.action === 'startTikTokCommentDeletion') {
    const { tabId } = message;
    orchestrateTikTokCommentDeletion(tabId);
    sendResponse({ started: true });
  }

  if (message.action === 'stopDeletion') {
    deletionState.isActive = false;
    sendResponse({ stopped: true });
  }

  if (message.action === 'getDeletionState') {
    sendResponse(deletionState);
  }

  return true;
});

console.log('[Expunged] Background service worker ready');
