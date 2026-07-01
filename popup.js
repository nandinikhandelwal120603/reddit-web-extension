document.addEventListener('DOMContentLoaded', () => {
  // Elements
  const configSection = document.getElementById('config-section');
  const progressSection = document.getElementById('progress-section');
  
  const storiesCountInput = document.getElementById('stories-count');
  const downloadJsonCheckbox = document.getElementById('download-json');
  const downloadCsvCheckbox = document.getElementById('download-csv');
  const includeCommentsCheckbox = document.getElementById('include-comments');
  const includeMetadataCheckbox = document.getElementById('include-metadata');
  const autoDownloadCheckbox = document.getElementById('auto-download');
  
  const startBtn = document.getElementById('start-btn');
  const stopBtn = document.getElementById('stop-btn');
  
  const progressText = document.getElementById('progress-text');
  const progressFill = document.getElementById('progress-fill');
  const statusText = document.getElementById('status-text');

  // Load saved configuration and check current status
  chrome.storage.local.get(['config', 'scrapingState'], (result) => {
    if (result.config) {
      storiesCountInput.value = result.config.storiesCount || 50;
      downloadJsonCheckbox.checked = result.config.downloadJson !== false;
      downloadCsvCheckbox.checked = !!result.config.downloadCsv;
      includeCommentsCheckbox.checked = !!result.config.includeComments;
      includeMetadataCheckbox.checked = result.config.includeMetadata !== false;
      autoDownloadCheckbox.checked = result.config.autoDownload !== false;
    }

    if (result.scrapingState && result.scrapingState.isActive) {
      showProgress(result.scrapingState);
    }
  });

  // Start scraping
  startBtn.addEventListener('click', async () => {
    const storiesCount = parseInt(storiesCountInput.value, 10);
    if (isNaN(storiesCount) || storiesCount <= 0) {
      alert('Please enter a valid number of stories to scrape.');
      return;
    }

    // Check active tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !tab.url.startsWith('https://www.reddit.com/')) {
      alert('Please navigate to a Reddit page (e.g., subreddit feed, search results, or home feed) before starting.');
      return;
    }

    const config = {
      storiesCount,
      downloadJson: downloadJsonCheckbox.checked,
      downloadCsv: downloadCsvCheckbox.checked,
      includeComments: includeCommentsCheckbox.checked,
      includeMetadata: includeMetadataCheckbox.checked,
      autoDownload: autoDownloadCheckbox.checked
    };

    // Save configuration
    chrome.storage.local.set({ config });

    // Hide config, show progress
    configSection.classList.add('hidden');
    progressSection.classList.remove('hidden');
    progressText.textContent = `0 / ${storiesCount}`;
    progressFill.style.width = '0%';
    statusText.textContent = 'Initializing scraper...';

    // Start scraping process via background worker
    chrome.runtime.sendMessage({
      action: 'START_SCRAPING',
      config,
      tabId: tab.id,
      tabUrl: tab.url
    });
  });

  // Stop scraping
  stopBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'STOP_SCRAPING' });
  });

  // Listen for progress updates
  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === 'PROGRESS_UPDATE') {
      showProgress(message.state);
    }
  });

  function showProgress(state) {
    if (state.isActive) {
      configSection.classList.add('hidden');
      progressSection.classList.remove('hidden');
      
      const count = state.count || 0;
      const target = state.target || 50;
      const phase = state.phase || 'collecting'; // 'collecting' or 'extracting'
      
      progressText.textContent = `${count} / ${target}`;
      
      // Calculate progress percentage
      let percent = 0;
      if (phase === 'collecting') {
        // Gathering URLs is phase 1, maxes out at 30% of progress bar
        percent = Math.min(30, (count / target) * 30);
        statusText.textContent = `[1/2] Finding posts: ${count} found...`;
      } else {
        // Visiting and extracting is phase 2, maps from 30% to 100%
        percent = 30 + Math.min(70, (count / target) * 70);
        statusText.textContent = `[2/2] Extracting: Visiting post ${count + 1} of ${target}...`;
      }
      
      progressFill.style.width = `${percent}%`;
      
      if (state.statusMsg) {
        statusText.textContent = state.statusMsg;
      }
    } else {
      // Scraping is done or stopped
      setTimeout(() => {
        configSection.classList.remove('hidden');
        progressSection.classList.add('hidden');
      }, 1500);

      if (state.statusMsg) {
        statusText.textContent = state.statusMsg;
      }
    }
  }
});
