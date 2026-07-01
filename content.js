// Use 'var' to prevent redeclaration SyntaxErrors across multiple injections
var scrollInterval = scrollInterval || null;

if (!window.redditScraperLoaded) {
  window.redditScraperLoaded = true;

  // Listen for messages from background script or popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'COLLECT_URLS') {
    const target = message.limit;
    
    // Stop any existing scroll interval
    if (scrollInterval) {
      clearInterval(scrollInterval);
    }
    
    startScrollingAndCollecting(
      target,
      (count) => {
        // Send incremental progress back
        chrome.runtime.sendMessage({
          action: 'COLLECT_PROGRESS',
          count: count,
          target: target
        });
      },
      (urls) => {
        // Complete collection
        chrome.runtime.sendMessage({
          action: 'COLLECT_COMPLETE',
          urls: urls
        });
      }
    );
    sendResponse({ status: 'started' });
    return false;
  }
  
  if (message.action === 'STOP_COLLECTING') {
    if (scrollInterval) {
      clearInterval(scrollInterval);
      scrollInterval = null;
    }
    sendResponse({ status: 'stopped' });
    return false;
  }
  
  if (message.action === 'EXTRACT_POST_DETAILS') {
    // Wait a brief moment to ensure dynamic content / shadow DOM is loaded
    setTimeout(() => {
      try {
        const details = extractPostDetails(message.options);
        sendResponse({ success: true, details: details });
      } catch (err) {
        sendResponse({ success: false, error: err.toString() });
      }
    }, 1500); // 1.5 seconds delay gives Reddit time to finish loading UI JS
    return true; // Keep message channel open for async response
  }
});

// URL Collector Helper
function collectUrls() {
  const urls = new Set();
  
  // Selector A: Reddit V3 custom element <shreddit-post>
  const shredditPosts = document.querySelectorAll('shreddit-post');
  shredditPosts.forEach(post => {
    // Skip advertisements/sponsored posts
    if (post.hasAttribute('promoted') && post.getAttribute('promoted') === 'true') {
      return;
    }
    
    const permalink = post.getAttribute('permalink');
    if (permalink) {
      urls.add(new URL(permalink, window.location.origin).href);
    } else {
      const contentHref = post.getAttribute('content-href');
      if (contentHref) {
        urls.add(new URL(contentHref, window.location.origin).href);
      }
    }
  });

  // Selector B: Fallback anchor tag search
  const anchors = document.querySelectorAll('a[href*="/comments/"]');
  anchors.forEach(a => {
    const href = a.getAttribute('href');
    if (!href) return;
    
    // Ignore anchors targeting comments directly or with query params
    if (href.includes('?commentId') || href.includes('#')) return;
    
    // Match common reddit post URL structure:
    // e.g. /r/confession/comments/xyz123/title/ or /comments/xyz123/title/
    const match = href.match(/\/r\/[a-zA-Z0-9_]+\/comments\/[a-zA-Z0-9]+\/[a-zA-Z0-9_-]+/i) ||
                  href.match(/\/comments\/[a-zA-Z0-9]+\/[a-zA-Z0-9_-]+/i);
    
    if (match) {
      urls.add(new URL(match[0], window.location.origin).href);
    }
  });

  return Array.from(urls);
}

// Scrolling loop Orchestrator
function startScrollingAndCollecting(target, onUpdate, onComplete) {
  let lastHeight = document.documentElement.scrollHeight;
  let collected = [];
  let noChangeCount = 0;
  
  scrollInterval = setInterval(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    
    collected = collectUrls();
    onUpdate(collected.length);
    
    const currentHeight = document.documentElement.scrollHeight;
    
    // Stop condition 1: target reached
    if (collected.length >= target) {
      clearInterval(scrollInterval);
      scrollInterval = null;
      onComplete(collected.slice(0, target));
      return;
    }
    
    // Stop condition 2: reached end of subreddit feed (no more content loads)
    if (currentHeight === lastHeight) {
      noChangeCount++;
      if (noChangeCount >= 6) { // ~6 seconds without height changes
        clearInterval(scrollInterval);
        scrollInterval = null;
        onComplete(collected);
      }
    } else {
      noChangeCount = 0;
      lastHeight = currentHeight;
    }
  }, 1000);
}

// Story and Post Detail Extractor
function extractPostDetails(options) {
  const result = {};
  
  // URL
  result.url = window.location.href;
  
  const shredditPost = document.querySelector('shreddit-post');
  
  // Title Extraction
  if (shredditPost && shredditPost.getAttribute('post-title')) {
    result.title = shredditPost.getAttribute('post-title');
  } else {
    const h1 = document.querySelector('h1');
    let title = h1 ? h1.textContent.trim() : document.title;
    // Clean up common Reddit title suffixes
    title = title.replace(/\s*:\s*r\/[a-zA-Z0-9_]+/i, '').replace(/\s*-\s*Reddit/i, '');
    result.title = title;
  }
  
  // Author Extraction
  if (shredditPost && shredditPost.getAttribute('author')) {
    result.author = shredditPost.getAttribute('author');
  } else {
    const authorLink = document.querySelector('a[href*="/user/"]');
    result.author = authorLink ? authorLink.textContent.replace('u/', '').trim() : 'unknown';
  }
  
  // Upvotes Score
  if (shredditPost && shredditPost.getAttribute('score')) {
    result.upvotes = shredditPost.getAttribute('score');
  } else {
    const scoreElement = document.querySelector('[id^="post-score-"]');
    result.upvotes = scoreElement ? scoreElement.textContent.trim() : '0';
  }
  
  // Comment Count
  if (shredditPost && shredditPost.getAttribute('comment-count')) {
    result.comments = shredditPost.getAttribute('comment-count');
  } else {
    const countEl = document.querySelector('[id^="comment-count-"]');
    result.comments = countEl ? countEl.textContent.trim() : '0';
  }

  // Date/Time
  if (shredditPost && shredditPost.getAttribute('created-timestamp')) {
    result.date = shredditPost.getAttribute('created-timestamp');
  } else {
    const timeEl = document.querySelector('time');
    result.date = timeEl ? (timeEl.getAttribute('datetime') || timeEl.textContent.trim()) : 'unknown';
  }
  
  // Post Body Text (Story content)
  let storyText = '';
  const bodyContainers = [
    document.querySelector('div[slot="text-body"]'),
    document.querySelector('div[id$="-post-rtjson-content"]'),
    document.querySelector('.text-neutral-content'),
    shredditPost ? shredditPost.querySelector('div.md') : null,
    document.querySelector('.post-body'),
    document.querySelector('div[data-click-id="text"]')
  ];
  
  let foundContainer = bodyContainers.find(c => c !== null && c !== undefined);
  if (foundContainer) {
    const paragraphs = foundContainer.querySelectorAll('p');
    if (paragraphs.length > 0) {
      storyText = Array.from(paragraphs).map(p => p.textContent.trim()).join('\n\n');
    } else {
      storyText = foundContainer.textContent.trim();
    }
  } else {
    // Fallback: search general paragraph elements inside container
    const container = shredditPost || document.querySelector('article') || document.body;
    const paragraphs = container.querySelectorAll('p');
    if (paragraphs.length > 0) {
      // Filter out typical UI elements / metadata paragraph elements if any
      storyText = Array.from(paragraphs)
        .map(p => p.textContent.trim())
        .filter(text => text.length > 20) // Stories usually have long paragraphs
        .join('\n\n');
    }
  }
  
  result.story = storyText || '(No story text found)';

  // Sub-Comments Extraction (if enabled)
  if (options.includeComments) {
    const commentsList = [];
    const shredditComments = document.querySelectorAll('shreddit-comment');
    
    let count = 0;
    for (let i = 0; i < shredditComments.length && count < 5; i++) {
      const commentEl = shredditComments[i];
      const author = commentEl.getAttribute('author') || 'unknown';
      const score = commentEl.getAttribute('score') || '0';
      
      let body = '';
      const bodyEl = commentEl.querySelector('div[slot="comment"]') || 
                     commentEl.querySelector('div[id$="-comment-rtjson-content"]') ||
                     commentEl.querySelector('.md');
      if (bodyEl) {
        const paragraphs = bodyEl.querySelectorAll('p');
        if (paragraphs.length > 0) {
          body = Array.from(paragraphs).map(p => p.textContent.trim()).join('\n');
        } else {
          body = bodyEl.textContent.trim();
        }
      } else {
        body = commentEl.textContent.trim();
      }
      
      if (body) {
        commentsList.push({
          author: author,
          score: score,
          body: body
        });
        count++;
      }
    }
    result.extracted_comments = commentsList;
  }
  
  return result;
}
}
