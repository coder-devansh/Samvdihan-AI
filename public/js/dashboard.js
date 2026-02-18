// dashboard.js – User Dashboard

if (!requireAuth('user')) {
  // redirect handled in function
}

let currentMode = 'text';
let isRecording = false;
let recognition = null;
let currentFile = null;
let socket = null;
// currentLanguage is defined in main.js
let loadingTimeout;

function showLoading() {
  const overlay = document.getElementById('loading-overlay');
  if (overlay) overlay.classList.add('active');
  clearTimeout(loadingTimeout);
  loadingTimeout = setTimeout(() => hideLoading(), 10000);
}

function hideLoading() {
  const overlay = document.getElementById('loading-overlay');
  if (overlay) overlay.classList.remove('active');
  clearTimeout(loadingTimeout);
}

document.addEventListener('DOMContentLoaded', async () => {
  console.log('DOM loaded, initializing dashboard...');
  try {
    initializeEventListeners();
    initializeSpeechRecognition();
    await loadUserData();
    await loadChatHistory();
    await loadAds();

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('upgrade') === 'premium') {
      switchSection('premium');
    } else if (urlParams.get('upgrade') === 'ads') {
      removeAds();
    }

    // Initialize Socket.io for lawyer chat
    const token = AuthHelper.getToken();
    if (token && typeof io !== 'undefined') {
      socket = io({ auth: { token } });
      socket.on('connect', () => {
        const user = AuthHelper.getUser();
        if (user) socket.emit('join', { userId: user.id });
      });
      socket.on('newMessage', (msg) => {
        const chatModal = document.getElementById('lawyerChatModal');
        if (chatModal && chatModal.classList.contains('active')) {
          addMessageToChatModal(msg);
        }
        showToast('New message from lawyer', 'info');
      });
    } else if (typeof io === 'undefined') {
      console.warn('Socket.io not loaded');
    }
  } catch (error) {
    console.error('Initialization error:', error);
    hideLoading();
    showToast('Failed to initialize dashboard', 'error');
  }
});

function initializeEventListeners() {
  console.log('Initializing event listeners');

  // Navigation
  document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', () => switchSection(item.dataset.section));
  });

  // Logout
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) logoutBtn.addEventListener('click', logout);

  // Mode tabs
  document.querySelectorAll('.mode-btn').forEach(tab => {
    tab.addEventListener('click', () => switchMode(tab.dataset.mode));
  });

  // Text input
  const sendTextBtn = document.getElementById('sendTextBtn');
  const textQuery = document.getElementById('textQuery');
  if (sendTextBtn) sendTextBtn.addEventListener('click', sendTextQuery);
  if (textQuery) {
    textQuery.addEventListener('keypress', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendTextQuery();
      }
    });
  }

  // Voice
  const voiceBtn = document.getElementById('voiceRecordBtn');
  if (voiceBtn) voiceBtn.addEventListener('click', toggleVoiceRecording);

  // Visual upload
  const uploadZone = document.getElementById('uploadZone');
  const fileInput = document.getElementById('fileInput');
  const removeFileBtn = document.getElementById('remove-file');
  const sendVisualBtn = document.getElementById('sendVisualBtn');

  if (uploadZone) uploadZone.addEventListener('click', () => fileInput?.click());
  if (fileInput) fileInput.addEventListener('change', handleFileSelect);
  if (removeFileBtn) removeFileBtn.addEventListener('click', removeSelectedFile);
  if (sendVisualBtn) sendVisualBtn.addEventListener('click', sendVisualQuery);

  // Password change
  const passwordForm = document.getElementById('passwordForm');
  if (passwordForm) passwordForm.addEventListener('submit', handlePasswordChange);

  // Upgrade buttons
  const upgradeAdBtn = document.getElementById('upgradeAdBtn');
  const upgradeLawyerBtn = document.getElementById('upgradeLawyerBtn');
  if (upgradeAdBtn) upgradeAdBtn.addEventListener('click', () => switchSection('premium'));
  if (upgradeLawyerBtn) upgradeLawyerBtn.addEventListener('click', () => switchSection('premium'));

  // Premium plan selection
  const monthlyBtn = document.getElementById('monthlyPlanBtn');
  const yearlyBtn = document.getElementById('yearlyPlanBtn');
  if (monthlyBtn) monthlyBtn.addEventListener('click', () => processUpgrade('monthly'));
  if (yearlyBtn) yearlyBtn.addEventListener('click', () => processUpgrade('yearly'));

  // Lawyer chat modal
  const closeChatBtn = document.getElementById('closeChatModal');
  const sendMsgBtn = document.getElementById('sendMessageBtn');
  const chatInput = document.getElementById('chatInput');

  if (closeChatBtn) closeChatBtn.addEventListener('click', closeChatModal);
  if (sendMsgBtn) sendMsgBtn.addEventListener('click', sendMessage);
  if (chatInput) {
    chatInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') sendMessage();
    });
  }

  // Delete account
  const deleteBtn = document.getElementById('deleteAccountBtn');
  if (deleteBtn) deleteBtn.addEventListener('click', requestDeletion);

  // Settings tabs
  document.querySelectorAll('.settings-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.settings-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.settings-panel').forEach(p => p.classList.remove('active'));
      const panelId = tab.dataset.tab + '-panel';
      const panel = document.getElementById(panelId);
      if (panel) panel.classList.add('active');
    });
  });

  // Language preference
  document.querySelectorAll('.lang-option').forEach(btn => {
    btn.addEventListener('click', () => {
      const lang = btn.dataset.lang;
      setLanguage(lang);
      document.querySelectorAll('.lang-option').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  // Suggestion chips - quick query buttons
  document.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const query = currentLanguage === 'hi' 
        ? (chip.dataset.hiQuery || chip.dataset.query) 
        : chip.dataset.query;
      if (query) {
        document.getElementById('textQuery').value = query;
        sendTextQuery();
      }
    });
  });
}

function initializeSpeechRecognition() {
  if ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = currentLanguage === 'hi' ? 'hi-IN' : 'en-IN';

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      const voiceTranscript = document.getElementById('voice-transcript');
      if (voiceTranscript) voiceTranscript.textContent = transcript;
    };

    recognition.onend = () => {
      isRecording = false;
      updateVoiceUI();
    };

    recognition.onerror = (event) => {
      console.error('Speech recognition error:', event.error);
      isRecording = false;
      updateVoiceUI();
      showToast('Voice recognition error: ' + event.error, 'error');
    };
  } else {
    console.warn('Speech recognition not supported');
  }
}

function toggleVoiceRecording() {
  if (!recognition) {
    showToast('Voice recognition not supported in your browser', 'error');
    return;
  }

  if (isRecording) {
    recognition.stop();
    isRecording = false;
    const voiceTranscript = document.getElementById('voice-transcript');
    const transcript = voiceTranscript ? voiceTranscript.textContent : '';
    if (transcript.trim()) {
      sendVoiceQuery(transcript);
    }
  } else {
    navigator.mediaDevices.getUserMedia({ audio: true })
      .then(() => {
        recognition.lang = currentLanguage === 'hi' ? 'hi-IN' : 'en-IN';
        const voiceTranscript = document.getElementById('voice-transcript');
        if (voiceTranscript) voiceTranscript.textContent = '';
        recognition.start();
        isRecording = true;
        updateVoiceUI();
      })
      .catch(err => {
        showToast('Microphone permission denied', 'error');
        console.error('Mic error:', err);
      });
  }
}

function updateVoiceUI() {
  const btn = document.getElementById('voiceRecordBtn');
  const status = document.getElementById('voice-status');
  const visualizer = document.getElementById('voice-wave');

  if (isRecording) {
    btn?.classList.add('recording');
    if (status) status.innerHTML = '<p>Listening... Speak now</p>';
    visualizer?.classList.add('active');
  } else {
    btn?.classList.remove('recording');
    if (status) status.innerHTML = '<p>Tap the microphone to start speaking</p>';
    visualizer?.classList.remove('active');
  }
}

function switchSection(section) {
  document.querySelectorAll('.nav-item').forEach(item => {
    item.classList.toggle('active', item.dataset.section === section);
  });
  document.querySelectorAll('.section').forEach(sec => {
    sec.classList.toggle('active', sec.id === section + '-section');
  });
}

function switchMode(mode) {
  currentMode = mode;
  document.querySelectorAll('.mode-btn').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  });
  document.querySelectorAll('.input-mode').forEach(panel => {
    panel.classList.toggle('active', panel.id === mode + '-input');
  });
}

async function loadUserData() {
  showLoading();
  try {
    const user = await AuthHelper.getProfile();
    if (!user) {
      throw new Error('Failed to load user profile');
    }

    // Sidebar
    const userNameSpan = document.getElementById('userName');
    const userAvatarDiv = document.getElementById('userAvatar');
    if (userNameSpan) userNameSpan.textContent = user.fullName || 'User';
    if (userAvatarDiv) userAvatarDiv.textContent = (user.fullName || 'U').charAt(0);

    // Profile settings (readonly)
    const profileName = document.getElementById('profileName');
    const profileEmail = document.getElementById('profileEmail');
    const profilePhone = document.getElementById('profilePhone');
    const profilePlan = document.getElementById('profilePlan');

    if (profileName) profileName.value = user.fullName || '';
    if (profileEmail) profileEmail.value = user.email || '';
    if (profilePhone) profilePhone.value = user.phone || '';
    if (profilePlan) profilePlan.value = user.isPremium ? 'Premium' : 'Free';

    // Premium status
    const premiumBadge = document.getElementById('premium-badge');
    const lawyersGate = document.getElementById('lawyersGate');
    const lawyersGrid = document.getElementById('lawyersGrid');

    if (user.isPremium) {
      if (premiumBadge) premiumBadge.style.display = 'inline-block';
      if (lawyersGate) lawyersGate.style.display = 'none';
      if (lawyersGrid) {
        lawyersGrid.style.display = 'grid';
        await loadLawyers();
      }
    } else {
      if (premiumBadge) premiumBadge.style.display = 'none';
      if (lawyersGate) lawyersGate.style.display = 'flex';
      if (lawyersGrid) lawyersGrid.style.display = 'none';
    }

    // Ads
    const adBanner = document.getElementById('adBanner');
    if (adBanner && (user.adsRemoved || user.isPremium)) {
      adBanner.style.display = 'none';
    }
  } catch (error) {
    console.error('Error loading user data:', error);
    showToast('Failed to load user data', 'error');
  } finally {
    hideLoading();
  }
}

async function sendTextQuery() {
  const query = document.getElementById('textQuery').value.trim();
  if (!query) return;

  addMessageToChat('user', query);
  document.getElementById('textQuery').value = '';

  showLoading();
  try {
    const result = await AuthHelper.sendConsultation(query, 'text');
    if (result) {
      addMessageToChat('ai', result.response);
      showResponse(result);
    } else {
      showToast('Failed to get response', 'error');
    }
  } catch (error) {
    showToast('Network error', 'error');
    console.error(error);
  } finally {
    hideLoading();
  }
}

async function sendVoiceQuery(transcript) {
  if (!transcript.trim()) return;

  showLoading();
  try {
    const result = await AuthHelper.sendConsultation(transcript, 'voice');
    if (result) {
      showResponse(result);
      speakText(result.response);
    } else {
      showToast('Failed to get response', 'error');
    }
  } catch (error) {
    showToast('Network error', 'error');
    console.error(error);
  } finally {
    hideLoading();
  }
}

// Format AI response with markdown-like rendering
function formatAIResponse(content) {
  let formatted = content;
  
  // Escape HTML first for user safety
  formatted = escapeHtml(formatted);
  
  // Bold text: **text** -> <strong>text</strong>
  formatted = formatted.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  
  // Italic text: *text* -> <em>text</em>
  formatted = formatted.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  
  // Headers: lines starting with ## or ###
  formatted = formatted.replace(/^### (.*$)/gm, '<h4 class="ai-header">$1</h4>');
  formatted = formatted.replace(/^## (.*$)/gm, '<h3 class="ai-header">$1</h3>');
  
  // Numbered lists: 1. text -> proper list item
  formatted = formatted.replace(/^(\d+)\. (.*)$/gm, '<div class="ai-list-item"><span class="list-number">$1.</span> $2</div>');
  
  // Bullet points: - text or • text
  formatted = formatted.replace(/^[-•] (.*)$/gm, '<div class="ai-bullet">• $1</div>');
  
  // Code/Section references in backticks
  formatted = formatted.replace(/`([^`]+)`/g, '<code class="ai-code">$1</code>');
  
  // Warning/Disclaimer emoji
  formatted = formatted.replace(/⚠️/g, '<span class="warning-icon">⚠️</span>');
  
  // Line breaks
  formatted = formatted.replace(/\n\n/g, '</p><p>');
  formatted = formatted.replace(/\n/g, '<br>');
  
  return `<p>${formatted}</p>`;
}

function addMessageToChat(sender, content) {
  const container = document.getElementById('chatMessages');
  if (!container) return;

  const welcome = container.querySelector('.welcome-message');
  if (welcome) welcome.remove();

  const messageDiv = document.createElement('div');
  messageDiv.className = `chat-message ${sender}`;
  const avatar = sender === 'user' ? '<i class="fas fa-user"></i>' : '<i class="fas fa-robot"></i>';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  
  // Format content based on sender
  const formattedContent = sender === 'ai' ? formatAIResponse(content) : `<p>${escapeHtml(content)}</p>`;
  
  messageDiv.innerHTML = `
    <div class="message-avatar">${avatar}</div>
    <div class="message-content">${formattedContent}<span class="message-time">${time}</span></div>
  `;
  container.appendChild(messageDiv);
  container.scrollTop = container.scrollHeight;
}

function showResponse(data) {
  const responseArea = document.getElementById('response-area');
  const responseContent = document.getElementById('response-content');
  const citationsArea = document.getElementById('citations-area');
  const citationsList = document.getElementById('citations-list');

  if (!responseArea || !responseContent) return;

  responseArea.style.display = 'block';
  responseContent.innerHTML = data.response.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');

  if (data.citations && data.citations.length && citationsArea && citationsList) {
    citationsArea.style.display = 'block';
    citationsList.innerHTML = data.citations.map(c => `<li>${escapeHtml(c)}</li>`).join('');
  } else if (citationsArea) {
    citationsArea.style.display = 'none';
  }
  responseArea.scrollIntoView({ behavior: 'smooth' });
}

function speakText(text) {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = currentLanguage === 'hi' ? 'hi-IN' : 'en-IN';
    utterance.rate = 0.9;
    window.speechSynthesis.speak(utterance);
  }
}

function handleFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    showToast('File too large (max 5MB)', 'error');
    return;
  }
  currentFile = file;
  const previewArea = document.getElementById('preview-area');
  const visualQueryArea = document.getElementById('visual-query-area');
  if (previewArea) previewArea.style.display = 'block';
  if (visualQueryArea) visualQueryArea.style.display = 'flex';

  const reader = new FileReader();
  reader.onload = (e) => {
    const imagePreview = document.getElementById('image-preview');
    if (imagePreview) imagePreview.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function removeSelectedFile() {
  currentFile = null;
  const fileInput = document.getElementById('fileInput');
  const previewArea = document.getElementById('preview-area');
  const visualQueryArea = document.getElementById('visual-query-area');
  if (fileInput) fileInput.value = '';
  if (previewArea) previewArea.style.display = 'none';
  if (visualQueryArea) visualQueryArea.style.display = 'none';
}

async function sendVisualQuery() {
  if (!currentFile) {
    showToast('Please select a file first', 'error');
    return;
  }
  const query = document.getElementById('visualQuery').value.trim() || 'Please analyze this file';

  showLoading();
  try {
    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64 = e.target.result;
      const result = await AuthHelper.sendConsultation(query, 'visual', base64);
      if (result) {
        showResponse(result);
      } else {
        showToast('Failed to process file', 'error');
      }
      hideLoading();
    };
    reader.readAsDataURL(currentFile);
  } catch (error) {
    showToast('Error processing file', 'error');
    hideLoading();
  }
}

async function loadChatHistory() {
  try {
    const history = await AuthHelper.getChatHistory();
    const container = document.getElementById('historyList');
    if (!container) return;

    if (history.length === 0) {
      container.innerHTML = '<div class="empty-state"><i class="fas fa-history"></i><p>No consultation history yet</p></div>';
      return;
    }
    container.innerHTML = history.map((item, idx) => `
      <div class="history-item" onclick="viewHistoryItem(${idx})">
        <div class="history-header"><span class="history-mode"><i class="fas fa-${item.mode === 'text' ? 'keyboard' : item.mode === 'voice' ? 'microphone' : 'camera'}"></i> ${item.mode}</span><span class="history-date">${new Date(item.timestamp).toLocaleDateString()}</span></div>
        <div class="history-query">${escapeHtml(item.query)}</div>
        <div class="history-preview">${escapeHtml(item.response.substring(0, 100))}...</div>
      </div>
    `).join('');
  } catch (error) {
    console.error('Error loading history:', error);
  }
}

function viewHistoryItem(index) {
  switchSection('consult');
}

async function loadLawyers() {
  try {
    const lawyers = await AuthHelper.getLawyers();
    const container = document.getElementById('lawyersGrid');
    if (!container) return;

    if (lawyers.length === 0) {
      container.innerHTML = '<p>No lawyers available at the moment.</p>';
      return;
    }
    container.innerHTML = lawyers.map(l => `
      <div class="lawyer-card">
        <div class="lawyer-header"><div class="lawyer-avatar">${l.fullName.split(' ').map(n => n[0]).join('')}</div><h3>${escapeHtml(l.fullName)}</h3><p>${escapeHtml(l.specialization?.join(', ') || 'General Practice')}</p></div>
        <div class="lawyer-body"><div class="lawyer-info-row"><i class="fas fa-briefcase"></i><span>${l.experience || 0} years experience</span></div><div class="lawyer-info-row"><i class="fas fa-map-marker-alt"></i><span>${escapeHtml(l.courtJurisdiction || 'N/A')}</span></div></div>
        <div class="lawyer-footer"><button class="btn btn-primary" onclick="openChatModal('${l._id}', '${escapeHtml(l.fullName)}')"><i class="fas fa-comments"></i> Chat</button></div>
      </div>
    `).join('');
  } catch (error) {
    console.error('Error loading lawyers:', error);
  }
}

async function loadAds() {
  try {
    const ads = await AuthHelper.getAds();
    if (ads.length > 0) {
      const ad = ads[Math.floor(Math.random() * ads.length)];
      const adText = document.getElementById('ad-text');
      if (adText) adText.textContent = ad.content;
    }
  } catch (error) {
    console.error('Error loading ads:', error);
  }
}

async function handlePasswordChange(e) {
  e.preventDefault();
  const newPass = document.getElementById('newPassword').value;
  const confirm = document.getElementById('confirmPassword').value;

  if (!newPass || !confirm) {
    showToast('Please fill all fields', 'error');
    return;
  }

  if (newPass !== confirm) {
    showToast('Passwords do not match', 'error');
    return;
  }

  showLoading();
  try {
    const reqRes = await AuthHelper.apiRequest('/api/user/change-password-request', { method: 'POST' });
    if (!reqRes.ok) {
      const err = await reqRes.json();
      showToast(err.message || 'Failed to request OTP', 'error');
      return;
    }
    await reqRes.json(); // OTP sent
    hideLoading();
    openOtpModalForPasswordChange(newPass);
  } catch (error) {
    showToast('Network error', 'error');
    hideLoading();
  }
}

function openOtpModalForPasswordChange(newPassword) {
  const modal = document.createElement('div');
  modal.className = 'modal active';
  modal.id = 'passwordOtpModal';
  modal.innerHTML = `
    <div class="modal-overlay"></div>
    <div class="modal-content">
      <button class="modal-close" onclick="this.closest('.modal').remove()">&times;</button>
      <div class="modal-header">
        <h3 data-en="Enter OTP" data-hi="OTP दर्ज करें">Enter OTP</h3>
        <p data-en="OTP sent to your email" data-hi="आपके ईमेल पर OTP भेजा गया">OTP sent to your email</p>
      </div>
      <form id="passwordOtpForm">
        <div class="form-group">
          <label for="password-otp" data-en="OTP" data-hi="OTP">OTP</label>
          <input type="text" id="password-otp" maxlength="6" required>
        </div>
        <button type="submit" class="btn btn-primary btn-block">
          <i class="fas fa-check"></i>
          <span data-en="Verify" data-hi="सत्यापित करें">Verify</span>
        </button>
      </form>
    </div>
  `;
  document.body.appendChild(modal);

  document.getElementById('passwordOtpForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const otp = document.getElementById('password-otp').value;
    showLoading();
    try {
      const res = await AuthHelper.apiRequest('/api/user/change-password-verify', {
        method: 'POST',
        body: JSON.stringify({ otp, newPassword })
      });
      if (res.ok) {
        showToast('Password changed');
        modal.remove();
        document.getElementById('passwordForm').reset();
      } else {
        const err = await res.json();
        showToast(err.message || 'Change failed', 'error');
      }
    } catch (error) {
      showToast('Network error', 'error');
    } finally {
      hideLoading();
    }
  });
}

async function requestDeletion() {
  if (!confirm('Are you sure you want to request account deletion?')) return;
  showLoading();
  try {
    const ok = await AuthHelper.requestAccountDeletion();
    if (ok) {
      showToast('Deletion request submitted');
      setTimeout(logout, 2000);
    } else {
      showToast('Request failed', 'error');
    }
  } catch (error) {
    showToast('Network error', 'error');
  } finally {
    hideLoading();
  }
}

async function processUpgrade(plan) {
  showLoading();
  try {
    const ok = await AuthHelper.upgradeToPremium();
    if (ok) {
      showToast('Upgraded to Premium!');
      await loadUserData();
      switchSection('consult');
    } else {
      showToast('Upgrade failed', 'error');
    }
  } catch (error) {
    showToast('Network error', 'error');
  } finally {
    hideLoading();
  }
}

async function removeAds() {
  showLoading();
  try {
    const ok = await AuthHelper.removeAds();
    if (ok) {
      showToast('Ads removed!');
      const adBanner = document.getElementById('adBanner');
      if (adBanner) adBanner.style.display = 'none';
    } else {
      showToast('Failed to remove ads', 'error');
    }
  } catch (error) {
    showToast('Network error', 'error');
  } finally {
    hideLoading();
  }
}

// Store current lawyer ID for chat
let currentLawyerId = null;

function openChatModal(lawyerId, lawyerName) {
  currentLawyerId = lawyerId;
  const nameSpan = document.getElementById('chatLawyerName');
  if (nameSpan) nameSpan.textContent = lawyerName;
  const modal = document.getElementById('lawyerChatModal');
  if (modal) modal.classList.add('active');
  // TODO: Load previous messages
}

function closeChatModal() {
  const modal = document.getElementById('lawyerChatModal');
  if (modal) modal.classList.remove('active');
}

function sendMessage() {
  const input = document.getElementById('chatInput');
  const msg = input ? input.value.trim() : '';
  if (!msg || !currentLawyerId) return;

  const chatDiv = document.getElementById('lawyerChatMessages');
  if (chatDiv) {
    chatDiv.innerHTML += `<div class="chat-message user"><div class="message-avatar"><i class="fas fa-user"></i></div><div class="message-content"><p>${escapeHtml(msg)}</p></div></div>`;
    chatDiv.scrollTop = chatDiv.scrollHeight;
  }

  if (input) input.value = '';

  if (socket) {
    const user = AuthHelper.getUser();
    socket.emit('sendMessage', { from: user.id, to: currentLawyerId, message: msg, role: 'user' });
  }
}

function addMessageToChatModal(msg) {
  const chatDiv = document.getElementById('lawyerChatMessages');
  if (!chatDiv) return;
  const senderClass = msg.sender === 'user' ? 'user' : 'lawyer';
  const avatar = msg.sender === 'user' ? '<i class="fas fa-user"></i>' : '<i class="fas fa-user-tie"></i>';
  chatDiv.innerHTML += `<div class="chat-message ${senderClass}"><div class="message-avatar">${avatar}</div><div class="message-content"><p>${escapeHtml(msg.content)}</p></div></div>`;
  chatDiv.scrollTop = chatDiv.scrollHeight;
}