/**
 * Facebook Platform Implementation
 */

const FacebookPlatform = {
  id: 'facebook',
  name: 'Facebook',
  domain: 'facebook.com',

  getUrls() {
    return {
      comments: 'https://www.facebook.com/me/allactivity?activity_history=false&category_key=COMMENTSCLUSTER',
      reactions: 'https://www.facebook.com/me/allactivity?activity_history=false&category_key=LIKEDPOSTS'
    };
  },

  getPageDetection() {
    return {
      comments: (url) => url.includes('facebook.com') && url.includes('allactivity') && url.includes('COMMENTSCLUSTER'),
      reactions: (url) => url.includes('facebook.com') && url.includes('allactivity') && url.includes('LIKEDPOSTS'),
      anyActivity: (url) => url.includes('facebook.com') && url.includes('allactivity'),
      onSite: (url) => url.includes('facebook.com')
    };
  },

  requiresManualNavigation() {
    return false;
  },

  getManualNavigationInstructions(type) {
    return '';
  },

  getCleanupFunction() {
    // This function runs in the Facebook page context (must be self-contained)
    return function cleanupActivities(type, excludeOwnPosts) {
      // Tunables (ms). Lower loopDelay = faster, but higher rate-limit risk.
      const CFG = {
        loopDelay: 400,       // pause between deletions
        menuTimeout: 3000,    // max wait for menu to open
        confirmTimeout: 1500, // max wait for confirm dialog or item removal
        removeTimeout: 3000,  // max wait for item to leave the DOM
        scrollTimeout: 3000   // max wait for new items after scrolling
      };

      let deletedCount = 0;
      let noChangeCount = 0;
      const maxNoChangeAttempts = 5;
      const skipped = new WeakSet(); // buttons skipped on purpose (own-post / no delete option)
      window.stopDeleting = false;

      const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

      // Poll fn until truthy or timeout; returns the value or null
      async function waitFor(fn, timeout, interval = 50) {
        const end = Date.now() + timeout;
        while (true) {
          const v = fn();
          if (v) return v;
          if (Date.now() >= end) return null;
          await wait(interval);
        }
      }

      function scrollDown() {
        window.scrollTo(0, document.body.scrollHeight);
      }

      function updatePopup(count, finished = false) {
        try {
          chrome.runtime.sendMessage({
            type: finished ? 'finished' : 'updateCounter',
            count: count
          });
        } catch (e) {
          // Silently fail if popup is closed
        }
      }

      function isCommentOnOwnPost(button) {
        if (!excludeOwnPosts) {
          return false;
        }

        const container = button.closest('[role="article"]') || button.closest('div[data-ad-preview]') || button.closest('li');
        if (!container) return false;

        const text = container.textContent.toLowerCase();

        if (text.includes('you commented on your') ||
            text.includes('your post') && text.includes('comment')) {
          return true;
        }

        return false;
      }

      function findActivityItems() {
        const allButtons = Array.from(document.querySelectorAll('[role="button"]'));

        return allButtons.filter(btn => {
          if (skipped.has(btn)) return false;

          const ariaLabel = btn.getAttribute('aria-label') || '';

          if (!ariaLabel.toLowerCase().includes('more options')) {
            return false;
          }

          const parent = btn.closest('div[role="main"]') || btn.closest('[data-pagelet]');
          if (parent) {
            const parentText = parent.textContent.toLowerCase();
            if (parentText.includes('delete chat') || parentText.includes('archive chat')) {
              return false;
            }
            if (parentText.includes('reacted') ||
                parentText.includes('liked') ||
                parentText.includes('commented') ||
                parentText.includes('shared')) {
              return true;
            }
          }

          return false;
        });
      }

      function findDeleteOption() {
        const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));

        for (const item of menuItems) {
          const text = item.textContent.toLowerCase();
          if (text.includes('unlike') ||
              text.includes('delete') ||
              text.includes('remove') ||
              text.includes('move to trash') ||
              text.includes('move to bin')) {
            if (!text.includes('chat')) {
              return item;
            }
          }
        }
        return null;
      }

      function findConfirmButton() {
        const buttons = Array.from(document.querySelectorAll('[role="button"]'));
        for (const btn of buttons) {
          const text = btn.textContent.trim().toLowerCase();
          if ((text === 'delete' ||
               text === 'confirm' ||
               text === 'remove' ||
               text === 'move to trash' ||
               text === 'move to bin') &&
              !text.includes('chat')) {
            return btn;
          }
        }
        return null;
      }

      function closeMenus() {
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          keyCode: 27,
          which: 27,
          bubbles: true
        }));
      }

      async function deleteNext() {
        if (window.stopDeleting) {
          alert('Deletion stopped. Refresh the page to see results.');
          return false;
        }

        let activityButtons = findActivityItems();

        if (activityButtons.length === 0) {
          // Scroll, then return as soon as new items appear instead of a blind 3s sleep
          scrollDown();
          const found = await waitFor(() => findActivityItems().length > 0, CFG.scrollTimeout, 150);

          if (!found) {
            noChangeCount++;

            if (noChangeCount >= maxNoChangeAttempts) {
              updatePopup(deletedCount, true);
              alert(`Completed! Deleted ${deletedCount} ${type}. Refresh the page to see results.`);
              return false;
            }
          } else {
            noChangeCount = 0;
          }
          return true;
        }

        noChangeCount = 0;

        const btn = activityButtons[0];

        // Skip own-post comments; remember the button so we move on to the next one
        if (isCommentOnOwnPost(btn)) {
          skipped.add(btn);
          return true;
        }

        btn.click();

        // Wait for the menu option instead of a fixed 1.5s
        const deleteOption = await waitFor(findDeleteOption, CFG.menuTimeout);
        if (!deleteOption) {
          skipped.add(btn);
          closeMenus();
          return true;
        }

        deleteOption.click();

        // Continue as soon as a confirm dialog shows up or the item is already gone
        await waitFor(
          () => findConfirmButton() || !document.contains(btn),
          CFG.confirmTimeout
        );

        const confirmButton = findConfirmButton();
        if (confirmButton) {
          confirmButton.click();
        }

        // Soft wait for the row to leave the DOM. Not a pass/fail check:
        // Facebook may recycle or keep the node, so we proceed either way.
        await waitFor(() => !document.contains(btn), CFG.removeTimeout, 100);

        deletedCount++;
        updatePopup(deletedCount);

        // Always dismiss leftovers (same as original; no wait)
        closeMenus();

        return true;
      }

      async function deleteLoop() {
        while (true) {
          const shouldContinue = await deleteNext();
          if (!shouldContinue) {
            break;
          }

          await wait(CFG.loopDelay);
        }
      }

      deleteLoop().catch(err => {
        alert(`Error occurred: ${err.message}`);
      });
    };
  }
};
