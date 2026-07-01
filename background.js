// Global State
const state = {
  isActive: false,
  config: null,
  tabId: null,
  tabUrl: '',
  phase: 'collecting', // 'collecting' | 'extracting'
  count: 0,
  target: 0,
  statusMsg: 'Waiting...',
  urls: [],
  results: [],
  activeTabId: null,
  timeoutId: null
};

// State Updater
function updateState(newData) {
  Object.assign(state, newData);
  
  // Persist state to local storage so popup can restore UI on reopen
  chrome.storage.local.set({
    scrapingState: {
      isActive: state.isActive,
      phase: state.phase,
      count: state.count,
      target: state.target,
      statusMsg: state.statusMsg,
      tabUrl: state.tabUrl
    }
  });

  // Notify popup if it is open
  chrome.runtime.sendMessage({
    action: 'PROGRESS_UPDATE',
    state: {
      isActive: state.isActive,
      phase: state.phase,
      count: state.count,
      target: state.target,
      statusMsg: state.statusMsg
    }
  }, () => {
    // Suppress error if popup is closed
    const err = chrome.runtime.lastError;
  });
}

// Listen to actions from popup and content scripts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'START_SCRAPING') {
    startScraping(message.config, message.tabId, message.tabUrl);
  }
  
  if (message.action === 'STOP_SCRAPING') {
    stopScraping('Scraping stopped by user.');
  }

  if (message.action === 'COLLECT_PROGRESS') {
    if (state.isActive && state.phase === 'collecting') {
      updateState({
        count: message.count,
        statusMsg: `Scrolling feed... Found ${message.count} of ${message.target} post URLs.`
      });
    }
  }

  if (message.action === 'COLLECT_COMPLETE') {
    if (state.isActive && state.phase === 'collecting') {
      if (message.urls.length === 0) {
        stopScraping('No story links could be found on the page. Make sure you are on a subreddit post feed.');
      } else {
        updateState({
          phase: 'extracting',
          urls: message.urls,
          count: 0,
          target: message.urls.length,
          results: [],
          statusMsg: `Found ${message.urls.length} URLs. Starting detail extraction...`
        });
        
        // Begin sequential extraction
        processNextUrl();
      }
    }
  }
});

// Start Scraping Flow
function startScraping(config, tabId, tabUrl) {
  state.isActive = true;
  state.config = config;
  state.tabId = tabId;
  state.tabUrl = tabUrl;
  state.phase = 'collecting';
  state.count = 0;
  state.target = config.storiesCount;
  state.statusMsg = 'Scrolling page to gather post URLs...';
  state.urls = [];
  state.results = [];
  state.activeTabId = null;
  state.timeoutId = null;

  updateState({});

  // Command listing tab to start collecting
  chrome.tabs.sendMessage(tabId, {
    action: 'COLLECT_URLS',
    limit: config.storiesCount
  }, (response) => {
    if (chrome.runtime.lastError) {
      console.warn("Could not message active tab content script. Injecting script manually...");
      // Programmatic injection fallback if content script is not loaded yet
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['content.js']
      }, () => {
        // Retry message after script loads
        chrome.tabs.sendMessage(tabId, {
          action: 'COLLECT_URLS',
          limit: config.storiesCount
        });
      });
    }
  });
}

// Stop Scraping Flow
function stopScraping(statusMsg = 'Scraping stopped.') {
  state.isActive = false;
  state.statusMsg = statusMsg;

  if (state.timeoutId) {
    clearTimeout(state.timeoutId);
    state.timeoutId = null;
  }

  // Close any background tab used for extraction
  if (state.activeTabId) {
    chrome.tabs.remove(state.activeTabId, () => {
      const err = chrome.runtime.lastError; // Ignore errors
    });
    state.activeTabId = null;
  }

  // Signal URL-collection content script to stop scrolling
  if (state.phase === 'collecting' && state.tabId) {
    chrome.tabs.sendMessage(state.tabId, { action: 'STOP_COLLECTING' }, () => {
      const err = chrome.runtime.lastError;
    });
  }

  updateState({});
}

// Extract next post details in queue
function processNextUrl() {
  if (!state.isActive) return;

  if (state.count >= state.urls.length || state.count >= state.config.storiesCount) {
    // Scraping completed
    updateState({
      statusMsg: `Scraping completed! Generating downloads for ${state.results.length} stories...`
    });
    
    triggerDownloads();
    
    // Deactivate state after downloading
    setTimeout(() => {
      updateState({
        isActive: false,
        statusMsg: `Finished! Downloaded ${state.results.length} stories.`
      });
    }, 1500);
    return;
  }

  const currentUrl = state.urls[state.count];
  visitUrl(currentUrl);
}

// Sequential tab visit and parsing implementation
function visitUrl(url) {
  let completed = false;
  let listener = null;
  
  // 12-second safety timeout per post
  state.timeoutId = setTimeout(() => {
    if (completed) return;
    completed = true;
    
    if (listener) {
      chrome.tabs.onUpdated.removeListener(listener);
    }
    
    console.warn("Timeout visiting URL: " + url);
    if (state.activeTabId) {
      chrome.tabs.remove(state.activeTabId, () => {
        const err = chrome.runtime.lastError;
        state.count++;
        updateState({ statusMsg: 'Timeout on post. Skipping...' });
        processNextUrl();
      });
    }
  }, 12000);

  chrome.tabs.create({ url: url, active: false }, (tab) => {
    state.activeTabId = tab.id;
    
    listener = (tabId, changeInfo) => {
      if (tabId === tab.id && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        
        // Wait minor delay for page scripts/react components to populate DOM text content
        setTimeout(() => {
          if (completed) return;
          
          chrome.tabs.sendMessage(tab.id, {
            action: 'EXTRACT_POST_DETAILS',
            options: {
              includeComments: state.config.includeComments
            }
          }, (response) => {
            if (completed) return;
            completed = true;
            clearTimeout(state.timeoutId);
            
            if (chrome.runtime.lastError) {
              console.error("Content script execution error:", chrome.runtime.lastError.message);
            } else if (response && response.success) {
              const detail = response.details;
              
              // Remove metadata keys if option unchecked
              if (!state.config.includeMetadata) {
                delete detail.author;
                delete detail.upvotes;
                delete detail.comments;
                delete detail.date;
              }
              state.results.push(detail);
            }
            
            // Close tab and advance
            chrome.tabs.remove(tab.id, () => {
              const err = chrome.runtime.lastError;
              state.count++;
              updateState({});
              processNextUrl();
            });
          });
        }, 800);
      }
    };
    
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// Subreddit parser helper
function getSubredditName(url) {
  try {
    const urlObj = new URL(url);
    // Check for search query first
    if (urlObj.pathname.startsWith('/search')) {
      const q = urlObj.searchParams.get('q');
      if (q) {
        return `search_${q.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      }
    }
    // Fallback to /r/subreddit name
    const match = urlObj.pathname.match(/\/r\/([a-zA-Z0-9_]+)/);
    if (match) {
      return match[1];
    }
    // Fallback to home/popular/etc
    return 'reddit';
  } catch (e) {
    return 'reddit';
  }
}

// Safe base64 conversion helper supporting unicode strings in service workers
function safeBtoa(str) {
  const utf8Bytes = new TextEncoder().encode(str);
  let binString = "";
  for (let i = 0; i < utf8Bytes.length; i++) {
    binString += String.fromCharCode(utf8Bytes[i]);
  }
  return btoa(binString);
}

// CSV Formatter
function convertToCSV(data, config) {
  const headers = ['Title', 'Story', 'URL'];
  if (config.includeMetadata) {
    headers.push('Author', 'Upvotes', 'Comment Count', 'Date');
  }
  if (config.includeComments) {
    headers.push('Top Comments');
  }
  
  const escapeCSV = (val) => {
    if (val === undefined || val === null) return '';
    let str = String(val);
    str = str.replace(/"/g, '""');
    if (/[",\n\r]/.test(str)) {
      return `"${str}"`;
    }
    return str;
  };
  
  const rows = [headers.join(',')];
  
  for (const item of data) {
    const row = [];
    row.push(escapeCSV(item.title));
    row.push(escapeCSV(item.story));
    row.push(escapeCSV(item.url));
    
    if (config.includeMetadata) {
      row.push(escapeCSV(item.author));
      row.push(escapeCSV(item.upvotes));
      row.push(escapeCSV(item.comments));
      row.push(escapeCSV(item.date));
    }
    
    if (config.includeComments) {
      if (item.extracted_comments && item.extracted_comments.length > 0) {
        const serializedComments = item.extracted_comments.map((c, idx) => {
          return `${idx + 1}. [u/${c.author}] (Score: ${c.score}): ${c.body}`;
        }).join('\n\n');
        row.push(escapeCSV(serializedComments));
      } else {
        row.push('');
      }
    }
    
    rows.push(row.join(','));
  }
  
  return rows.join('\r\n');
}

// Download triggering
function triggerDownloads() {
  const subreddit = getSubredditName(state.tabUrl);
  const count = state.results.length;
  
  if (state.config.downloadJson) {
    const jsonStr = JSON.stringify(state.results, null, 2);
    const base64Json = safeBtoa(jsonStr);
    const dataUrl = 'data:application/json;charset=utf-8;base64,' + base64Json;
    const filename = `reddit_${subreddit}_${count}.json`;
    
    chrome.downloads.download({
      url: dataUrl,
      filename: filename,
      saveAs: !state.config.autoDownload
    });
  }
  
  if (state.config.downloadCsv) {
    const csvStr = convertToCSV(state.results, state.config);
    const base64Csv = safeBtoa(csvStr);
    const dataUrl = 'data:text/csv;charset=utf-8;base64,' + base64Csv;
    const filename = `reddit_${subreddit}_${count}.csv`;
    
    chrome.downloads.download({
      url: dataUrl,
      filename: filename,
      saveAs: !state.config.autoDownload
    });
  }
}
