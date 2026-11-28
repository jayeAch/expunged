/**
 * Content Script - Runs on all TikTok pages
 * Listens for commands from the background script and executes actions
 */

console.log('[Expunged] Content script loaded on:', window.location.href);

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Resolves the instant the selector matches (MutationObserver, no polling lag)
const waitForElement = (selector, timeout = 10000) => {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(selector);
    if (existing) return resolve(existing);

    const observer = new MutationObserver(() => {
      const el = document.querySelector(selector);
      if (el) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(el);
      }
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timeout: Element ${selector} not found`));
    }, timeout);

    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
};

// Resolves when the selector no longer matches (or on timeout, never rejects)
const waitForGone = (selector, timeout = 2000) => {
  return new Promise((resolve) => {
    if (!document.querySelector(selector)) return resolve(true);

    const observer = new MutationObserver(() => {
      if (!document.querySelector(selector)) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(true);
      }
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      resolve(false);
    }, timeout);

    observer.observe(document.documentElement, { childList: true, subtree: true });
  });
};

// Poll a function until it returns truthy or timeout
const pollFor = async (fn, timeout = 1000, interval = 100) => {
  const end = Date.now() + timeout;
  while (true) {
    const v = fn();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(interval);
  }
};

function getPageType() {
  const url = window.location.href;
  if (url.includes('/explore')) return 'explore';
  if (url.includes('/video/')) return 'video';
  return 'other';
}

async function getUsername() {
  try {
    const profileButton = await waitForElement('[data-e2e="nav-profile"]', 3000);
    const href = profileButton.getAttribute('href');
    if (href && href.startsWith('/@')) {
      return href.replace('/@', '').split('?')[0].split('/')[0];
    }
  } catch (error) {
    console.log('[Expunged] Could not detect username:', error.message);
  }
  return null;
}

function findInboxItems() {
  return Array.from(document.querySelectorAll('[data-e2e="inbox-list-item"]'));
}

function getVideoUrlFromInboxItem(item) {
  const link = item.querySelector('a[href*="/video/"]');
  return link ? link.href : null;
}

function findMyCommentButton(username) {
  if (!username) return null;

  const commentWrappers = Array.from(document.querySelectorAll('[class*="CommentItemWrapper"]'));

  for (const wrapper of commentWrappers) {
    const usernameLink = wrapper.querySelector(`a[href="/@${username}"]`);
    if (usernameLink) {
      const moreButton = wrapper.querySelector('[class*="DivMore"][aria-haspopup="dialog"]');
      if (!moreButton) {
        return wrapper.querySelector('div[aria-haspopup="dialog"]');
      }
      return moreButton;
    }
  }

  return null;
}

async function deleteCommentOnCurrentPage(username) {
  console.log('[Expunged] Looking for comment by:', username);

  try {
    // Wait for comments to render, then poll briefly for ours.
    // Returns immediately when found; only a video with no comment of ours pays the full 1s.
    await waitForElement('[class*="CommentItemWrapper"]', 5000).catch(() => null);
    const commentButton = await pollFor(() => findMyCommentButton(username), 1000, 100);

    if (!commentButton) {
      console.log('[Expunged] No comment found by this user on this video');
      return { found: false };
    }

    console.log('[Expunged] Found comment, clicking three-dot menu...');
    commentButton.click();

    const deleteButton = await waitForElement('[data-e2e="comment-delete"]', 3000);
    deleteButton.click();
    console.log('[Expunged] Clicked delete button');

    const confirmButton = await waitForElement('[data-e2e="comment-modal-delete"]', 3000);
    confirmButton.click();
    console.log('[Expunged] Clicked confirm button');

    // Wait for the confirm modal to close instead of a blind 1.5s sleep
    await waitForGone('[data-e2e="comment-modal-delete"]', 2000);

    console.log('[Expunged] ✅ Comment deleted successfully');
    return { found: true, deleted: true };

  } catch (error) {
    console.error('[Expunged] Error deleting comment:', error);
    return { found: true, deleted: false, error: error.message };
  }
}

async function clickCommentsTab() {
  try {
    console.log('[Expunged] Clicking Comments tab...');
    const commentsTab = await waitForElement('[data-e2e="comments"]', 5000);
    commentsTab.click();
    console.log('[Expunged] ✅ Clicked Comments tab');
    // No fixed sleep: background polls getInboxItems until items render
    return { success: true };
  } catch (error) {
    console.error('[Expunged] Error clicking Comments tab:', error);
    return { success: false, error: error.message };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[Expunged] Received message:', message);

  (async () => {
    try {
      switch (message.action) {
        case 'getPageType':
          sendResponse({ pageType: getPageType() });
          break;

        case 'getUsername': {
          const username = await getUsername();
          sendResponse({ username });
          break;
        }

        case 'clickCommentsTab': {
          const tabResult = await clickCommentsTab();
          sendResponse(tabResult);
          break;
        }

        case 'getInboxItems': {
          const items = findInboxItems();
          const firstItemUrl = items.length > 0 ? getVideoUrlFromInboxItem(items[0]) : null;
          sendResponse({
            count: items.length,
            firstItemUrl
          });
          break;
        }

        case 'deleteComment': {
          const result = await deleteCommentOnCurrentPage(message.username);
          sendResponse(result);
          break;
        }

        case 'removeFirstInboxItem': {
          const inboxItems = findInboxItems();
          if (inboxItems.length > 0) {
            inboxItems[0].remove();
            sendResponse({ removed: true });
          } else {
            sendResponse({ removed: false });
          }
          break;
        }

        default:
          sendResponse({ error: 'Unknown action' });
      }
    } catch (error) {
      console.error('[Expunged] Error handling message:', error);
      sendResponse({ error: error.message });
    }
  })();

  return true;
});

console.log('[Expunged] Content script ready and listening for commands');
