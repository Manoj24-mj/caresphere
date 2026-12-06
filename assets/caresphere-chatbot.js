/**
 * CareSphere Floating AI Healthcare Assistant Chatbot
 * Grounded in verified CareSphere registries; supports Light/Dark/High-Contrast themes,
 * mobile full-screen scroll lock, keyboard Escape/Focus management, and Help Center coordination.
 */
(function(window) {
  'use strict';

  const STRINGS = {
    en: {
      launcherLabel: 'Ask CareSphere',
      launcherTooltip: 'Chat with CareSphere AI',
      launcherAriaOpen: 'Close CareSphere AI Assistant',
      launcherAriaClosed: 'Open CareSphere AI Assistant (Chat with CareSphere AI)',
      assistantName: 'CareSphere AI Assistant',
      statusOnline: 'Connected · Live Registry',
      statusOffline: 'Offline · Local Guide',
      minimizeLabel: 'Minimize chat',
      closeLabel: 'Close chat',
      quickLabel: 'Healthcare Quick Actions',
      inputPlaceholder: 'Ask about hospitals, beds, doctors, medicines, blood...',
      inputAria: 'Type a healthcare question',
      sendBtn: 'Send',
      sendingBtn: '...',
      thinking: 'Checking CareSphere registry...',
      helpCenterBtn: 'Open Help Center',
      welcome:
        'Hello! I can help you look up hospitals, General & ICU bed counts, doctors, Jan Aushadhi medicines, blood stock, or ambulance assistance across CareSphere. For urgent life-threatening emergencies, always call 108 or 112 immediately.',
      offlineNote:
        'Backend API is currently unreachable, so live hospital/bed figures cannot be confirmed. I can still direct you to CareSphere pages and verified baseline views.',
      suggestions: [
        'Where are ICU beds available?',
        'Find doctors near me',
        'Check Paracetamol availability',
        'Emergency 108 ambulance guidance'
      ],
      quickActions: [
        { id: 'hospitals', label: 'Find Nearby Hospitals' },
        { id: 'beds', label: 'Check Bed Availability' },
        { id: 'doctors', label: 'Find Doctors' },
        { id: 'medicines', label: 'Check Medicines' },
        { id: 'blood', label: 'Blood Availability' },
        { id: 'ambulances', label: 'Ambulance Assistance' }
      ],
      offlineReplies: {
        hospitals: {
          text: 'Live hospital telemetry is unavailable while offline. Open the Hospitals directory to inspect cached or baseline hospital records.',
          route: 'hospitals',
          actionLabel: 'Open Hospitals Directory'
        },
        beds: {
          text: 'Live bed counts require an active CareSphere backend connection. Open Bed Availability to view baseline capacity or retry connection.',
          route: 'beds',
          actionLabel: 'Open Bed Availability'
        },
        doctors: {
          text: 'Live OPD status is offline right now. You can still browse the Doctors directory for specialties and hospital attachments.',
          route: 'doctors',
          actionLabel: 'Browse Doctors'
        },
        medicines: {
          text: 'Live pharmacy inventory could not be verified offline. Open Medicine Availability to search baseline listings and Jan Aushadhi options.',
          route: 'medicines',
          actionLabel: 'Search Medicines'
        },
        blood: {
          text: 'Live blood bank unit counts require server connectivity. Open Blood Availability or contact hospital blood banks directly for urgent needs.',
          route: 'blood',
          actionLabel: 'Open Blood Stock'
        },
        ambulances: {
          text: 'For immediate medical emergencies, dial 108 or 112 right now. You can also open the Ambulance page or Emergency SOS dialog.',
          route: 'ambulances',
          actionLabel: 'Open Ambulance Services'
        }
      }
    },
    kn: {
      launcherLabel: 'CareSphere ಕೇಳಿ',
      launcherTooltip: 'CareSphere AI ಜೊತೆ ಚಾಟ್ ಮಾಡಿ',
      launcherAriaOpen: 'CareSphere AI ಸಹಾಯಕವನ್ನು ಮುಚ್ಚಿ',
      launcherAriaClosed: 'CareSphere AI ಸಹಾಯಕವನ್ನು ತೆರೆಯಿರಿ',
      assistantName: 'CareSphere AI ಸಹಾಯಕ',
      statusOnline: 'ಸಂಪರ್ಕಗೊಂಡಿದೆ · ಲೈವ್ ನೋಂದಣಿ',
      statusOffline: 'ಆಫ್‌ಲೈನ್ · ಸ್ಥಳೀಯ ಮಾರ್ಗದರ್ಶಿ',
      minimizeLabel: 'ಚಾಟ್ ಕಿರಿದಾಗಿಸಿ',
      closeLabel: 'ಚಾಟ್ ಮುಚ್ಚಿ',
      quickLabel: 'ತ್ವರಿತ ಆರೋಗ್ಯ ಸೇವೆಗಳು',
      inputPlaceholder: 'ಆಸ್ಪತ್ರೆಗಳು, ಹಾಸಿಗೆಗಳು, ವೈದ್ಯರು, ಔಷಧಿ ಬಗ್ಗೆ ಕೇಳಿ...',
      inputAria: 'ಆರೋಗ್ಯ ಪ್ರಶ್ನೆಯನ್ನು ಟೈಪ್ ಮಾಡಿ',
      sendBtn: 'ಕಳುಹಿಸಿ',
      sendingBtn: '...',
      thinking: 'CareSphere ಮಾಹಿತಿಯನ್ನು ಪರಿಶೀಲಿಸಲಾಗುತ್ತಿದೆ...',
      helpCenterBtn: 'ಸಹಾಯ ಕೇಂದ್ರ ತೆರೆಯಿರಿ',
      welcome:
        'ನಮಸ್ಕಾರ! ಆಸ್ಪತ್ರೆಗಳು, ಹಾಸಿಗೆ ಲಭ್ಯತೆ, ವೈದ್ಯರು, ಜನೌಷಧಿ ಔಷಧಿಗಳು, ರಕ್ತ ನಿಧಿ ಅಥವಾ ಆಂಬ್ಯುಲೆನ್ಸ್ ಸಹಾಯವನ್ನು ಹುಡುಕಲು ನಾನು ನಿಮಗೆ ಸಹಾಯ ಮಾಡಬಲ್ಲೆ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗಳಲ್ಲಿ ತಕ್ಷಣ 108 ಅಥವಾ 112ಕ್ಕೆ ಕರೆ ಮಾಡಿ.',
      offlineNote:
        'ಬ್ಯಾಕೆಂಡ್ API ಸಂಪರ್ಕ ಪ್ರಸ್ತುತ ಲಭ್ಯವಿಲ್ಲದ ಕಾರಣ ನೇರ ಸಂಖ್ಯೆಗಳನ್ನು ದೃಢೀಕರಿಸಲಾಗುವುದಿಲ್ಲ. CareSphere ಸೇವಾ ಪುಟಗಳಿಗೆ ನೇರವಾಗಿ ಹೋಗಬಹುದು.',
      suggestions: [
        'ICU ಹಾಸಿಗೆಗಳು ಎಲ್ಲಿ ಲಭ್ಯವಿವೆ?',
        'ಹತ್ತಿರದ ವೈದ್ಯರನ್ನು ಹುಡುಕಿ',
        'ಔಷಧಿ ಲಭ್ಯತೆ ಪರಿಶೀಲಿಸಿ',
        'ತುರ್ತು 108 ಆಂಬ್ಯುಲೆನ್ಸ್ ಸಹಾಯ'
      ],
      quickActions: [
        { id: 'hospitals', label: 'ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಗಳು' },
        { id: 'beds', label: 'ಹಾಸಿಗೆ ಲಭ್ಯತೆ' },
        { id: 'doctors', label: 'ವೈದ್ಯರನ್ನು ಹುಡುಕಿ' },
        { id: 'medicines', label: 'ಔಷಧಿಗಳು' },
        { id: 'blood', label: 'ರಕ್ತ ಲಭ್ಯತೆ' },
        { id: 'ambulances', label: 'ಆಂಬ್ಯುಲೆನ್ಸ್ ಸಹಾಯ' }
      ],
      offlineReplies: {}
    },
    hi: {
      launcherLabel: 'CareSphere से पूछें',
      launcherTooltip: 'CareSphere AI से चैट करें',
      launcherAriaOpen: 'CareSphere AI सहायक बंद करें',
      launcherAriaClosed: 'CareSphere AI सहायक खोलें',
      assistantName: 'CareSphere AI सहायक',
      statusOnline: 'कनेक्टेड · लाइव रजिस्ट्री',
      statusOffline: 'ऑफ़लाइन · स्थानीय गाइड',
      minimizeLabel: 'चैट छोटा करें',
      closeLabel: 'चैट बंद करें',
      quickLabel: 'त्वरित स्वास्थ्य सेवाएं',
      inputPlaceholder: 'अस्पताल, बेड, डॉक्टर, दवाइयां या रक्त के बारे में पूछें...',
      inputAria: 'स्वास्थ्य प्रश्न लिखें',
      sendBtn: 'भेजें',
      sendingBtn: '...',
      thinking: 'CareSphere रजिस्ट्री जांची जा रही है...',
      helpCenterBtn: 'सहायता केंद्र खोलें',
      welcome:
        'नमस्ते! मैं अस्पताल, जनरल व आईसीयू बेड, डॉक्टर, जन औषधि दवाइयां, ब्लड बैंक और एम्बुलेंस सहायता खोजने में आपकी मदद कर सकता हूँ। गंभीर आपातकाल में तुरंत 108 या 112 पर कॉल करें।',
      offlineNote:
        'बैकएंड API अभी उपलब्ध नहीं है, इसलिए लाइव संख्याओं की पुष्टि नहीं हो सकती। आप सीधे संबंधित CareSphere सेवा पृष्ठ खोल सकते हैं।',
      suggestions: [
        'आईसीयू बेड कहां उपलब्ध हैं?',
        'नज़दीकी डॉक्टर खोजें',
        'दवा उपलब्धता जांचें',
        'आपातकालीन 108 एम्बुलेंस सहायता'
      ],
      quickActions: [
        { id: 'hospitals', label: 'नज़दीकी अस्पताल' },
        { id: 'beds', label: 'बेड उपलब्धता' },
        { id: 'doctors', label: 'डॉक्टर खोजें' },
        { id: 'medicines', label: 'दवाइयां जांचें' },
        { id: 'blood', label: 'रक्त उपलब्धता' },
        { id: 'ambulances', label: 'एम्बुलेंस सहायता' }
      ],
      offlineReplies: {}
    }
  };

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[c]);
  }

  function detectLanguage() {
    const htmlLang = String(document.documentElement?.lang || '').toLowerCase();
    if (htmlLang === 'kn' || htmlLang === 'hi' || htmlLang === 'en') return htmlLang;
    try {
      const stored = localStorage.getItem('caresphere-language');
      if (stored === 'kn' || stored === 'hi' || stored === 'en') return stored;
    } catch {}
    return 'en';
  }

  function formatTime(date = new Date()) {
    try {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  const CareSphereChatbot = {
    state: {
      initialized: false,
      open: false,
      loading: false,
      isOnline: false,
      language: 'en',
      hasUnreadNotification: false,
      messages: []
    },
    _cleanupFns: [],

    isMainAppVisible() {
      const intro = document.getElementById('brandExperience');
      if (intro && !intro.hidden && intro.getAttribute('aria-hidden') !== 'true') return false;
      if (document.body.classList.contains('has-intro')) return false;
      const onboarding = document.getElementById('onboarding');
      if (onboarding && onboarding.classList.contains('is-open')) return false;
      const careApp = document.getElementById('careApp');
      if (careApp && (careApp.getAttribute('aria-hidden') === 'true' || careApp.hasAttribute('inert'))) {
        return false;
      }
      return true;
    },

    getStrings() {
      return STRINGS[this.state.language] || STRINGS.en;
    },

    isOpen() {
      return Boolean(this.state.open);
    },

    init() {
      if (this.state.initialized && document.getElementById('careSphereChatLauncher')) {
        this.updateVisibility();
        return;
      }

      // Remove any legacy duplicate Help Center launcher
      const legacyBtn = document.getElementById('floatingGuideAssistant');
      if (legacyBtn) legacyBtn.remove();

      this.state.language = detectLanguage();
      this.state.isOnline = Boolean(window.CareSphereAPI && window.CareSphereAPI.isOnline);
      if (this.state.messages.length === 0) {
        this.resetWelcomeMessages();
      }

      this.mountDOM();
      this.bindGlobalEvents();
      this.state.initialized = true;
      this.updateVisibility();
      this.renderPanel();
    },

    resetWelcomeMessages() {
      const s = this.getStrings();
      this.state.messages = [
        {
          id: 'welcome-1',
          role: 'assistant',
          text: s.welcome,
          suggestions: s.suggestions,
          timestamp: formatTime()
        }
      ];
    },

    mountDOM() {
      const iconMarkup = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12c0 4.4-4 8-9 8a9.8 9.8 0 0 1-4.2-.9L3 20l1.2-3.7A7.4 7.4 0 0 1 3 12c0-4.4 4-8 9-8s9 3.6 9 8z"/>
          <path d="M12 8.5v7"/>
          <path d="M8.5 12h7"/>
        </svg>`;

      let launcher = document.getElementById('careSphereChatLauncher');
      if (!launcher) {
        launcher = document.createElement('button');
        launcher.id = 'careSphereChatLauncher';
        launcher.className = 'cs-chat-launcher';
        launcher.type = 'button';
        launcher.dataset.open = 'false';
        launcher.innerHTML = `
          <span class="cs-chat-launcher-icon" aria-hidden="true">
            ${iconMarkup}
            <span class="cs-chat-unread-dot" id="csChatUnreadDot" hidden></span>
          </span>
          <span class="cs-chat-launcher-label" id="csChatLauncherLabel"></span>
        `;
        document.body.appendChild(launcher);
      }

      let panel = document.getElementById('careSphereChatPanel');
      if (!panel) {
        panel = document.createElement('section');
        panel.id = 'careSphereChatPanel';
        panel.className = 'cs-chat-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'false');
        panel.setAttribute('aria-labelledby', 'csChatTitle');
        panel.hidden = true;
        panel.innerHTML = `
          <header class="cs-chat-header">
            <div class="cs-chat-brand">
              <div class="cs-chat-avatar" aria-hidden="true">${iconMarkup}</div>
              <div class="cs-chat-title-wrap">
                <h2 class="cs-chat-title" id="csChatTitle"></h2>
                <div class="cs-chat-status" id="csChatStatus" data-online="false">
                  <span class="cs-chat-status-icon" id="csChatStatusIcon" aria-hidden="true">!</span>
                  <span id="csChatStatusText"></span>
                </div>
              </div>
            </div>
            <div class="cs-chat-header-actions">
              <button class="cs-chat-icon-btn" type="button" id="csChatHelpBtn" title="Open Help Center">?</button>
              <button class="cs-chat-icon-btn" type="button" id="csChatMinBtn">&minus;</button>
              <button class="cs-chat-icon-btn" type="button" id="csChatCloseBtn">&times;</button>
            </div>
          </header>
          <div class="cs-chat-quick-bar">
            <div class="cs-chat-quick-label" id="csChatQuickLabel"></div>
            <div class="cs-chat-chips" id="csChatQuickChips"></div>
          </div>
          <div class="cs-chat-messages" id="csChatMessages" role="log" aria-live="polite"></div>
          <form class="cs-chat-composer" id="csChatForm">
            <input class="cs-chat-input" id="csChatInput" type="text" maxlength="500" autocomplete="off">
            <button class="cs-chat-send-btn" id="csChatSendBtn" type="submit"></button>
          </form>
        `;
        document.body.appendChild(panel);
      }

      launcher.addEventListener('click', () => this.toggle());
      document.getElementById('csChatMinBtn')?.addEventListener('click', () => this.minimize());
      document.getElementById('csChatCloseBtn')?.addEventListener('click', () => this.close());
      document.getElementById('csChatHelpBtn')?.addEventListener('click', () => {
        this.close({ restoreFocus: false });
        if (window.CareSphereGuide) {
          window.CareSphereGuide.openDrawer();
        }
      });

      document.getElementById('csChatForm')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('csChatInput');
        const text = String(input?.value || '').trim();
        if (!text || this.state.loading) return;
        input.value = '';
        this.sendMessage(text);
      });

      panel.addEventListener('click', (e) => {
        const quickBtn = e.target.closest('[data-chat-quick]');
        if (quickBtn) {
          this.triggerQuickAction(quickBtn.dataset.chatQuick);
          return;
        }
        const suggestBtn = e.target.closest('[data-chat-suggest]');
        if (suggestBtn) {
          this.sendMessage(suggestBtn.dataset.chatSuggest);
          return;
        }
        const navBtn = e.target.closest('[data-chat-nav]');
        if (navBtn) {
          const route = navBtn.dataset.chatNav;
          if (route === 'help') {
            this.close({ restoreFocus: false });
            window.CareSphereGuide?.openDrawer?.();
            return;
          }
          if (route === 'sos') {
            this.close({ restoreFocus: false });
            window.CareSphereAppNav?.openSOS?.();
            return;
          }
          if (window.CareSphereAppNav?.navigateTo) {
            window.CareSphereAppNav.navigateTo(route);
            if (window.innerWidth <= 640) {
              this.close({ restoreFocus: false });
            }
          }
        }
      });
    },

    bindGlobalEvents() {
      const onKeyDown = (e) => {
        if (e.key === 'Escape' && this.state.open) {
          e.preventDefault();
          this.close();
        }
      };
      document.addEventListener('keydown', onKeyDown);
      this._cleanupFns.push(() => document.removeEventListener('keydown', onKeyDown));

      const onResize = () => this.syncScrollLock();
      window.addEventListener('resize', onResize);
      this._cleanupFns.push(() => window.removeEventListener('resize', onResize));

      const onLangLegacy = (e) => {
        if (e.detail?.language) this.setLanguage(e.detail.language);
      };
      const onLangChange = (e) => {
        if (e.detail?.language) this.setLanguage(e.detail.language);
      };
      window.addEventListener('caresphere:language', onLangLegacy);
      document.addEventListener('caresphere-languagechange', onLangChange);
      this._cleanupFns.push(() => {
        window.removeEventListener('caresphere:language', onLangLegacy);
        document.removeEventListener('caresphere-languagechange', onLangChange);
      });

      if (window.CareSphereAPI && typeof window.CareSphereAPI.onStatusChange === 'function') {
        const unsub = window.CareSphereAPI.onStatusChange((online) => {
          this.setStatus(online);
        });
        if (typeof unsub === 'function') this._cleanupFns.push(unsub);
      }

      try {
        const obs = new MutationObserver(() => this.updateVisibility());
        obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        const appEl = document.getElementById('careApp');
        if (appEl) obs.observe(appEl, { attributes: true, attributeFilter: ['aria-hidden', 'inert'] });
        const expEl = document.getElementById('brandExperience');
        if (expEl) obs.observe(expEl, { attributes: true, attributeFilter: ['hidden', 'aria-hidden'] });
        const onbEl = document.getElementById('onboarding');
        if (onbEl) obs.observe(onbEl, { attributes: true, attributeFilter: ['class'] });
        this._cleanupFns.push(() => obs.disconnect());
      } catch {}
    },

    updateVisibility() {
      const launcher = document.getElementById('careSphereChatLauncher');
      if (!launcher) return;
      const visible = this.isMainAppVisible();
      launcher.style.display = visible ? 'inline-flex' : 'none';
      if (!visible && this.state.open) {
        this.close({ restoreFocus: false });
      }
      this.syncLauncherChrome();
    },

    syncScrollLock() {
      const isMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
      if (this.state.open && isMobile) {
        document.body.classList.add('cs-chat-mobile-open');
      } else {
        document.body.classList.remove('cs-chat-mobile-open');
      }
    },

    syncLauncherChrome() {
      const s = this.getStrings();
      const launcher = document.getElementById('careSphereChatLauncher');
      const label = document.getElementById('csChatLauncherLabel');
      const dot = document.getElementById('csChatUnreadDot');
      if (launcher) {
        launcher.dataset.open = this.state.open ? 'true' : 'false';
        launcher.dataset.tooltip = s.launcherTooltip;
        launcher.title = s.launcherTooltip;
        launcher.setAttribute('aria-expanded', this.state.open ? 'true' : 'false');
        launcher.setAttribute('aria-label', this.state.open ? s.launcherAriaOpen : s.launcherAriaClosed);
      }
      if (label) {
        label.textContent = s.launcherLabel;
      }
      if (dot) {
        dot.hidden = !this.state.hasUnreadNotification || this.state.open;
      }
    },

    setStatus(online) {
      this.state.isOnline = Boolean(online);
      this.renderHeaderStatus();
    },

    setLanguage(lang) {
      if (!STRINGS[lang]) return;
      this.state.language = lang;
      if (this.state.messages.length <= 1 && this.state.messages[0]?.id === 'welcome-1') {
        this.resetWelcomeMessages();
      }
      this.renderPanel();
    },

    addNotification() {
      if (!this.state.open) {
        this.state.hasUnreadNotification = true;
        this.syncLauncherChrome();
      }
    },

    open() {
      if (!this.isMainAppVisible()) return;
      // Coordinate with Help Center drawer so panels never overlap on desktop/mobile
      if (window.CareSphereGuide?.state?.drawerOpen && typeof window.CareSphereGuide.closeDrawer === 'function') {
        window.CareSphereGuide.closeDrawer();
      }
      const panel = document.getElementById('careSphereChatPanel');
      if (!panel) return;
      this.state.open = true;
      this.state.hasUnreadNotification = false;
      panel.hidden = false;
      // Force transition frame when animations are enabled
      window.requestAnimationFrame(() => {
        panel.classList.add('is-open');
      });
      this.syncScrollLock();
      this.renderPanel();
      window.setTimeout(() => {
        document.getElementById('csChatInput')?.focus();
      }, 60);
    },

    minimize() {
      this.close();
    },

    close(opts = { restoreFocus: true }) {
      const panel = document.getElementById('careSphereChatPanel');
      this.state.open = false;
      this.syncScrollLock();
      this.syncLauncherChrome();
      if (panel) {
        panel.classList.remove('is-open');
        const reduced =
          document.documentElement?.dataset?.reducedMotion === 'true' ||
          window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        if (reduced) {
          panel.hidden = true;
        } else {
          window.setTimeout(() => {
            if (!this.state.open && panel) panel.hidden = true;
          }, 210);
        }
      }
      if (opts?.restoreFocus !== false && this.isMainAppVisible()) {
        document.getElementById('careSphereChatLauncher')?.focus();
      }
    },

    toggle() {
      if (this.state.open) {
        this.close();
      } else {
        this.open();
      }
    },

    triggerQuickAction(actionId) {
      const s = this.getStrings();
      const action = (s.quickActions || []).find(a => a.id === actionId) || STRINGS.en.quickActions.find(a => a.id === actionId);
      const label = action ? action.label : actionId;
      return this.sendMessage(label, actionId);
    },

    async sendMessage(text, quickAction = null) {
      const s = this.getStrings();
      const userMsg = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: String(text),
        timestamp: formatTime()
      };
      this.state.messages.push(userMsg);
      this.state.loading = true;
      this.renderMessages();

      const cityId = window.CareSphereAppNav?.getActiveCityId?.() || 'bengaluru';
      const api = window.CareSphereAPI;

      try {
        if (api && typeof api.sendChatQuery === 'function' && this.state.isOnline) {
          const res = await api.sendChatQuery({
            message: text,
            quickAction: quickAction || undefined,
            cityId,
            language: this.state.language
          });

          this.state.loading = false;
          if (res.success && res.data) {
            this.state.messages.push({
              id: `a-${Date.now()}`,
              role: 'assistant',
              text: res.data.reply,
              items: Array.isArray(res.data.items) ? res.data.items : [],
              suggestedRoute: res.data.suggestedRoute || null,
              actionLabel: res.data.actionLabel || null,
              timestamp: formatTime()
            });
          } else {
            if (res.offline) {
              this.setStatus(false);
            }
            const fallback = this.buildOfflineFallback(text, quickAction, res.error);
            this.state.messages.push(fallback);
          }
        } else {
          this.state.loading = false;
          this.state.messages.push(this.buildOfflineFallback(text, quickAction));
        }
      } catch (err) {
        this.state.loading = false;
        this.setStatus(false);
        this.state.messages.push(this.buildOfflineFallback(text, quickAction, err?.message));
      }

      this.renderPanel();
    },

    buildOfflineFallback(text, quickAction, apiError = null) {
      const s = this.getStrings();
      const enFallbacks = STRINGS.en.offlineReplies;
      const q = String(text || '').toLowerCase();
      let routeKey = quickAction || 'hospitals';
      if (!quickAction) {
        if (/bed|icu|oxygen|ventilator/.test(q)) routeKey = 'beds';
        else if (/doctor|specialist|opd/.test(q)) routeKey = 'doctors';
        else if (/medicine|pharmacy|paracetamol|aushadhi/.test(q)) routeKey = 'medicines';
        else if (/blood|platelet|plasma/.test(q)) routeKey = 'blood';
        else if (/ambulance|108|112|emergency|sos/.test(q)) routeKey = 'ambulances';
      }
      const match = s.offlineReplies?.[routeKey] || enFallbacks[routeKey] || enFallbacks.hospitals;
      const prefix = apiError ? `${s.offlineNote} (${apiError}) ` : `${s.offlineNote} `;
      return {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: `${prefix}${match.text}`,
        suggestedRoute: match.route,
        actionLabel: match.actionLabel,
        timestamp: formatTime()
      };
    },

    renderHeaderStatus() {
      const s = this.getStrings();
      const statusEl = document.getElementById('csChatStatus');
      const iconEl = document.getElementById('csChatStatusIcon');
      const textEl = document.getElementById('csChatStatusText');
      if (!statusEl || !iconEl || !textEl) return;
      statusEl.dataset.online = this.state.isOnline ? 'true' : 'false';
      iconEl.textContent = this.state.isOnline ? '✓' : '!';
      textEl.textContent = this.state.isOnline ? s.statusOnline : s.statusOffline;
    },

    renderPanel() {
      const s = this.getStrings();
      this.syncLauncherChrome();

      const titleEl = document.getElementById('csChatTitle');
      const quickLabel = document.getElementById('csChatQuickLabel');
      const quickWrap = document.getElementById('csChatQuickChips');
      const inputEl = document.getElementById('csChatInput');
      const sendBtn = document.getElementById('csChatSendBtn');
      const minBtn = document.getElementById('csChatMinBtn');
      const closeBtn = document.getElementById('csChatCloseBtn');
      const helpBtn = document.getElementById('csChatHelpBtn');

      if (titleEl) titleEl.textContent = s.assistantName;
      if (quickLabel) quickLabel.textContent = s.quickLabel;
      if (inputEl) {
        inputEl.placeholder = s.inputPlaceholder;
        inputEl.setAttribute('aria-label', s.inputAria);
      }
      if (sendBtn) {
        sendBtn.disabled = this.state.loading;
        sendBtn.textContent = this.state.loading ? s.sendingBtn : s.sendBtn;
      }
      if (minBtn) minBtn.setAttribute('aria-label', s.minimizeLabel);
      if (closeBtn) closeBtn.setAttribute('aria-label', s.closeLabel);
      if (helpBtn) {
        helpBtn.setAttribute('aria-label', s.helpCenterBtn);
        helpBtn.title = s.helpCenterBtn;
      }

      if (quickWrap) {
        quickWrap.innerHTML = (s.quickActions || []).map(qa => `
          <button class="cs-chat-chip" type="button" data-chat-quick="${escapeHtml(qa.id)}">${escapeHtml(qa.label)}</button>
        `).join('');
      }

      this.renderHeaderStatus();
      this.renderMessages();
    },

    renderMessages() {
      const wrap = document.getElementById('csChatMessages');
      if (!wrap) return;
      const s = this.getStrings();

      const html = this.state.messages.map(m => {
        const isUser = m.role === 'user';
        const itemsHtml = !isUser && Array.isArray(m.items) && m.items.length > 0
          ? `<div class="cs-chat-msg-items">
              ${m.items.map(it => `
                <div class="cs-chat-msg-item">
                  <strong>${escapeHtml(it.title)}</strong>
                  <span>${escapeHtml(it.meta)}</span>
                </div>
              `).join('')}
            </div>`
          : '';
        const suggestionsHtml = !isUser && Array.isArray(m.suggestions) && m.suggestions.length > 0
          ? `<div class="cs-chat-suggestions">
              ${m.suggestions.map(q => `
                <button class="cs-chat-suggest-btn" type="button" data-chat-suggest="${escapeHtml(q)}">${escapeHtml(q)}</button>
              `).join('')}
            </div>`
          : '';
        const actionHtml = !isUser && m.suggestedRoute && m.actionLabel
          ? `<div class="cs-chat-action-row">
              <button class="cs-chat-nav-btn" type="button" data-chat-nav="${escapeHtml(m.suggestedRoute)}">${escapeHtml(m.actionLabel)} &rarr;</button>
            </div>`
          : '';

        return `
          <div class="cs-chat-msg ${isUser ? 'user' : 'assistant'}">
            <div class="cs-chat-bubble">
              <div>${escapeHtml(m.text)}</div>
              ${itemsHtml}
            </div>
            ${suggestionsHtml}
            ${actionHtml}
            <span class="cs-chat-msg-meta">${escapeHtml(m.timestamp || '')}</span>
          </div>
        `;
      }).join('');

      const loadingHtml = this.state.loading
        ? `<div class="cs-chat-msg assistant"><div class="cs-chat-typing">${escapeHtml(s.thinking)}</div></div>`
        : '';

      wrap.innerHTML = html + loadingHtml;
      wrap.scrollTop = wrap.scrollHeight;
    },

    destroy() {
      this._cleanupFns.forEach(fn => {
        try { fn(); } catch {}
      });
      this._cleanupFns = [];
      document.getElementById('careSphereChatLauncher')?.remove();
      document.getElementById('careSphereChatPanel')?.remove();
      document.body.classList.remove('cs-chat-mobile-open');
      this.state.initialized = false;
      this.state.open = false;
      this.state.messages = [];
    }
  };

  window.CareSphereChatbot = CareSphereChatbot;
})(typeof window !== 'undefined' ? window : this);
