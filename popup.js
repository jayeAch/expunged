/**
 * Expunged Extension - Main Popup Script
 * Uses modular platform architecture for multi-platform support
 */

let currentPlatform = 'facebook';

// ============================================================================
// UI Helper Functions
// ============================================================================

function showStatus(message, type) {
  const status = document.getElementById('status');
  status.textContent = message;
  status.className = `status show ${type}`;
}

function showProgress() {
  document.getElementById('progressSection').style.display = 'block';
}

function updateCounter(count) {
  document.getElementById('deleteCounter').textContent = count;
  chrome.storage.local.set({ deleteCounter: count });
}

function showPageStatus(message, isOnPage) {
  const pageStatus = document.getElementById('pageStatus');
  pageStatus.textContent = message;
  pageStatus.className = isOnPage ? 'page-status on-page' : 'page-status not-on-page';
  pageStatus.style.display = 'flex';
}

function hidePageStatus() {
  document.getElementById('pageStatus').style.display = 'none';
}

// Disable Start while a run started from this popup is active.
// Optional #stopDeletion button is shown/hidden alongside it.
function setRunning(running) {
  const start = document.getElementById('startDeletion');
  const stop = document.getElementById('stopDeletion');
  if (start) start.disabled = running;
  if (stop) stop.style.display = running ? '' : 'none';
}

// ============================================================================
// Platform Management
// ============================================================================

function setPlatform(platformId) {
  if (!PlatformRegistry.has(platformId)) {
    console.error(`Platform ${platformId} not found`);
    return;
  }

  currentPlatform = platformId;
  chrome.storage.local.set({ currentPlatform: platformId });

  document.body.className = `theme-${platformId}`;

  document.querySelectorAll('.platform-btn').forEach(btn => {
    btn.classList.remove('active');
  });

  const capitalizedId = platformId.charAt(0).toUpperCase() + platformId.slice(1);
  const button = document.getElementById(`platform${capitalizedId}`);
  if (button) {
    button.classList.add('active');
  }

  checkCurrentPage();
}

function getCurrentPlatform() {
  return PlatformRegistry.get(currentPlatform);
}

// ============================================================================
// State Management
// ============================================================================

async function restoreState() {
  const {
    deleteCounter,
    isDeleting,
    excludeOwnPosts,
    currentPlatform: savedPlatform
  } = await chrome.storage.local.get([
    'deleteCounter',
    'isDeleting',
    'excludeOwnPosts',
    'currentPlatform'
  ]);

  // setPlatform also triggers checkCurrentPage
  if (savedPlatform && PlatformRegistry.has(savedPlatform)) {
    setPlatform(savedPlatform);
  } else {
    checkCurrentPage();
  }

  if (isDeleting && deleteCounter !== undefined) {
    showProgress();
    document.getElementById('deleteCounter').textContent = deleteCounter;
    showStatus(`Deleting items... Keep tab open!`, 'info');
    // Show Stop (if present) but leave Start enabled in case the stored flag is stale
    const stop = document.getElementById('stopDeletion');
    if (stop) stop.style.display = '';
  }

  if (excludeOwnPosts !== undefined) {
    document.getElementById('excludeOwnPosts').checked = excludeOwnPosts;
  }
}

// ============================================================================
// Page Detection
// ============================================================================

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function checkCurrentPage() {
  const tab = await getActiveTab();
  if (!tab || !tab.url) return;

  const platform = getCurrentPlatform();
  if (!platform) return;

  const detection = platform.getPageDetection();

  if (detection.comments(tab.url)) {
    showPageStatus(`✓ You are on the ${platform.name} Comments page`, true);
  } else if (detection.reactions(tab.url)) {
    showPageStatus(`✓ You are on the ${platform.name} Reactions page`, true);
  } else if (detection.anyActivity(tab.url)) {
    showPageStatus(`✓ You are on a ${platform.name} activity page`, true);
  } else if (detection.onSite(tab.url)) {
    showPageStatus('Navigate to an activity page using Step 1', false);
  } else {
    showPageStatus(`Not on ${platform.name} - click a button in Step 1`, false);
  }
}

// Resolves when the tab finishes loading (or after a timeout), instead of a blind 3s wait
function waitForTabLoad(tabId, timeout = 15000) {
  return new Promise((resolve) => {
    let timer;
    const listener = (updatedTabId, info) => {
      if (updatedTabId === tabId && info.status === 'complete') done();
    };
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    timer = setTimeout(done, timeout);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// ============================================================================
// Navigation
// ============================================================================

async function navigateToActivityPage(type) {
  const tab = await getActiveTab();
  const platform = getCurrentPlatform();

  if (!platform) {
    showStatus('Platform not found', 'error');
    return;
  }

  if (platform.requiresManualNavigation()) {
    const instructions = platform.getManualNavigationInstructions(type);
    showStatus(instructions, 'info');
    showPageStatus(`Open ${platform.name} and go to your profile to see your ${type}`, false);
    return;
  }

  const urls = platform.getUrls();
  const activityUrl = urls[type];

  if (!activityUrl) {
    showStatus(`${type} page not configured for ${platform.name}`, 'error');
    return;
  }

  // Save the selected type first so it can't be lost if navigation interrupts the popup
  await chrome.storage.local.set({ selectedType: type });

  showStatus(`Navigating to ${platform.name}...`, 'info');
  const loaded = waitForTabLoad(tab.id);
  await chrome.tabs.update(tab.id, { url: activityUrl });
  await loaded;

  showStatus(`Ready! Now click "Start Deleting" in Step 2`, 'success');
  if (platform.id === 'tiktok') {
    showPageStatus(`✓ On TikTok Explore - ready to delete ${type}`, true);
  } else {
    showPageStatus(`✓ You are on the ${type === 'comments' ? 'Comments' : 'Reactions'} page`, true);
  }
}

// ============================================================================
// Deletion Process
// ============================================================================

// Prefer what the URL says when it's unambiguous (Facebook); otherwise use the stored choice.
// TikTok's detectors overlap, so it always falls back to storage.
async function resolveType(url, detection) {
  const isComments = detection.comments(url);
  const isReactions = detection.reactions(url);
  if (isComments !== isReactions) return isComments ? 'comments' : 'reactions';

  const { selectedType } = await chrome.storage.local.get(['selectedType']);
  return selectedType || 'comments';
}

async function startDeletion() {
  const tab = await getActiveTab();
  const platform = getCurrentPlatform();

  if (!platform) {
    showStatus('Platform not found', 'error');
    return;
  }

  const detection = platform.getPageDetection();

  if (!tab || !tab.url || !detection.anyActivity(tab.url)) {
    showStatus('Please navigate to the activity page first using Step 1!', 'error');
    return;
  }

  const excludeOwnPosts = document.getElementById('excludeOwnPosts').checked;
  const type = await resolveType(tab.url, detection);

  console.log('Deleting type:', type);

  await chrome.storage.local.set({
    isDeleting: true,
    deleteType: type,
    excludeOwnPosts: excludeOwnPosts,
    deleteCounter: 0,
    deletePlatform: currentPlatform
  });

  showStatus(`Deleting items... Keep tab open!`, 'info');
  showProgress();
  updateCounter(0);
  setRunning(true);

  await executeCleanup(type, tab.id, excludeOwnPosts, platform);
}

async function executeCleanup(type, tabId, excludeOwnPosts, platform) {
  console.log('executeCleanup called with:', { platformId: platform.id, type, tabId });

  try {
    // TikTok comments: orchestrated by the background service worker
    if (platform.id === 'tiktok' && type === 'comments') {
      chrome.runtime.sendMessage({
        action: 'startTikTokCommentDeletion',
        tabId: tabId
      }, (response) => {
        if (chrome.runtime.lastError || !(response && response.started)) {
          console.error('❌ Failed to start background orchestration');
          showStatus('Error: Could not start comment deletion', 'error');
          setRunning(false);
          chrome.storage.local.set({ isDeleting: false });
        }
      });
      return;
    }

    // Everything else: inject the platform cleanup function into the page
    const cleanupFunc = platform.getCleanupFunction();

    await chrome.scripting.executeScript({
      target: { tabId: tabId },
      func: cleanupFunc,
      args: [type, excludeOwnPosts]
    });

  } catch (error) {
    console.error('Script injection error:', error);
    showStatus(`Error: ${error.message}`, 'error');
    setRunning(false);
    chrome.storage.local.set({ isDeleting: false });
  }
}

async function stopDeletion() {
  const tab = await getActiveTab();
  const platform = getCurrentPlatform();

  try {
    // TikTok comment orchestration lives in the background worker
    chrome.runtime.sendMessage({ action: 'stopDeletion' }, () => void chrome.runtime.lastError);

    // In-page cleanup loops check window.stopDeleting
    if (tab && platform && tab.url && platform.getPageDetection().onSite(tab.url)) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => { window.stopDeleting = true; }
      });
    }
  } catch (error) {
    console.error('Stop error:', error);
  }

  setRunning(false);
  chrome.storage.local.set({ isDeleting: false });
  showStatus('Stopped.', 'info');
}

// ============================================================================
// Event Listeners
// ============================================================================

// Single, permanent listener (previously one was added per run, so counters
// fired multiple times, and a reopened popup never received updates).
function setupMessageListener() {
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'updateCounter') {
      showProgress();
      updateCounter(message.count);
    } else if (message.type === 'finished') {
      showProgress();
      updateCounter(message.count);
      showStatus(`Completed! Deleted ${message.count} items.`, 'success');
      setRunning(false);
      chrome.storage.local.set({ isDeleting: false });
    }
  });
}

function setupEventListeners() {
  const platformIds = PlatformRegistry.getAllIds();
  platformIds.forEach(platformId => {
    const capitalizedId = platformId.charAt(0).toUpperCase() + platformId.slice(1);
    const button = document.getElementById(`platform${capitalizedId}`);
    if (button) {
      button.addEventListener('click', () => setPlatform(platformId));
    }
  });

  document.getElementById('navigateComments').addEventListener('click', async () => {
    hidePageStatus();
    await navigateToActivityPage('comments');
  });

  document.getElementById('navigateReactions').addEventListener('click', async () => {
    hidePageStatus();
    await navigateToActivityPage('reactions');
  });

  document.getElementById('startDeletion').addEventListener('click', startDeletion);

  // Persist the checkbox as soon as it changes, not only at start
  document.getElementById('excludeOwnPosts').addEventListener('change', (e) => {
    chrome.storage.local.set({ excludeOwnPosts: e.target.checked });
  });

  // Optional stop button (add <button id="stopDeletion">Stop</button> to popup.html)
  const stop = document.getElementById('stopDeletion');
  if (stop) stop.addEventListener('click', stopDeletion);
}

// ============================================================================
// Initialization
// ============================================================================

setupMessageListener();
setupEventListeners();
restoreState();
