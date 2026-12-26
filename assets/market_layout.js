/* Keep the existing page, stock history, and text-size handlers as the owners of their actions. */
(() => {
  'use strict';

  const head = document.querySelector('body > header .head');
  const nav = document.getElementById('mobilePageNav');
  const toggle = document.getElementById('mobilePageNavToggle');
  const menu = document.getElementById('mobilePageNavMenu');
  const fontControl = document.getElementById('fontScaleControl');
  const fontToggle = document.getElementById('fontScaleToggle');
  const fontMenu = document.getElementById('fontScaleMenu');
  const smallScreen = matchMedia('(max-width: 900px)');

  function closeNav() {
    nav?.classList.remove('open');
    toggle?.setAttribute('aria-expanded', 'false');
  }

  function mountBackButton() {
    const back = document.getElementById('backHomeBtn');
    if (!back || !head || nav?.parentNode !== head) return;

    // Keep both existing controls clear of tables and charts.
    // When leaving these views, return the controls to their original locations.
    const actions = head.querySelector('.header-actions');
    const views = document.querySelectorAll('#etfFlow, #selfReports, #reports, #flows');
    function place(btn, target) {
      if (!btn || !target || btn.parentElement === target) return;
      if (target === document.body) {
        target.appendChild(btn);
        return;
      }
      target.insertBefore(btn, target === head ? nav : target.firstChild);
      for (const key of ['position', 'top', 'right', 'bottom', 'left']) {
        btn.style.removeProperty(key);
      }
    }
    function dock() {
      const overChart = document.getElementById('stockDetailModal')?.classList.contains('open');
      const inView = !overChart && actions && [...views].some(view =>
        view.classList.contains('active') && (view.id !== 'flows' || view.classList.contains('advanced-mode')));
      place(document.getElementById('toTop'), inView ? actions : document.body);
      place(back, smallScreen.matches && !overChart ? head : inView ? actions : document.body);
    }
    const onView = new MutationObserver(dock);
    for (const view of views) onView.observe(view, {attributes:true, attributeFilter:['class']});

    function watchChart() {
      const chart = document.getElementById('stockDetailModal');
      if (!chart) return false;
      new MutationObserver(dock).observe(chart, {attributes: true, attributeFilter: ['class']});
      dock();
      return true;
    }

    dock();
    if (!watchChart()) {
      const onCreate = new MutationObserver(() => {
        if (watchChart()) onCreate.disconnect();
      });
      onCreate.observe(document.body, {childList: true});
    }
    const resize = () => {
      closeNav();
      fontMenu?.classList.remove('show');
      dock();
    };
    if (smallScreen.addEventListener) smallScreen.addEventListener('change', resize);
    else smallScreen.addListener(resize);
  }

  function navigationKeys() {
    if (!nav || !toggle || !menu || !menu.children.length) return;
    const native = document.getElementById('mobileNav');
    // This select remains the source of options for the existing menu.
    if (native) native.hidden = true;
    toggle.setAttribute('aria-controls', menu.id);
    toggle.setAttribute('aria-haspopup', 'menu');
    menu.setAttribute('aria-label', '切換分頁');

    const items = Array.from(menu.querySelectorAll('[data-mobile-page]'));
    if (!items.length) return;
    // Custom sorting moves the buttons, so arrow keys must follow their current order.
    function refreshOrder() {
      items.splice(0, items.length, ...menu.querySelectorAll('[data-mobile-page]'));
    }
    function focusItem(index) {
      const item = items[(index + items.length) % items.length];
      for (const button of items) button.tabIndex = button === item ? 0 : -1;
      item.focus();
    }
    function selection() {
      for (const item of items) {
        if (item.classList.contains('active')) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
      }
    }
    selection();
    new MutationObserver(selection).observe(menu, {
      attributes: true, attributeFilter: ['class'], subtree: true
    });

    toggle.addEventListener('click', event => {
      if (!nav.classList.contains('open')) return;
      refreshOrder();
      const current = Math.max(0, items.findIndex(item => item.classList.contains('active')));
      items.forEach((item, index) => { item.tabIndex = index === current ? 0 : -1; });
      if (event.detail === 0) focusItem(current);
    });
    nav.addEventListener('keydown', event => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target;
      refreshOrder();
      const current = items.indexOf(target);
      const key = event.key;
      if (key === 'Escape' && nav.classList.contains('open')) {
        event.preventDefault();
        closeNav();
        toggle.focus({preventScroll: true});
        return;
      }
      if (target === toggle && (key === 'ArrowDown' || key === 'ArrowUp')) {
        event.preventDefault();
        if (!nav.classList.contains('open')) toggle.click();
        focusItem(key === 'ArrowUp' ? -1 : 0);
      } else if (current >= 0 && ['Home', 'End', 'ArrowUp', 'ArrowDown'].includes(key)) {
        event.preventDefault();
        const step = key === 'ArrowUp' ? -1 : 1;
        focusItem(key === 'Home' ? 0 : key === 'End' ? -1 : current + step);
      }
    });
    menu.addEventListener('click', event => {
      if (event.detail === 0 && event.target.closest('[data-mobile-page]')) {
        toggle.focus({preventScroll: true});
      }
    });
  }

  function headerControls() {
    const theme = document.getElementById('themeToggle');
    if (theme) {
      const update = () => {
        theme.title = document.documentElement.dataset.theme === 'dark' ? '切換淺色模式' : '切換深色模式';
        theme.setAttribute('aria-label', theme.title);
      };
      update();
      new MutationObserver(update).observe(document.documentElement, {
        attributes: true, attributeFilter: ['data-theme']
      });
    }
    if (fontToggle && fontMenu) {
      const expanded = () => fontToggle.setAttribute('aria-expanded', String(fontMenu.classList.contains('show')));
      fontToggle.setAttribute('aria-controls', fontMenu.id);
      expanded();
      new MutationObserver(expanded).observe(fontMenu, {attributes: true, attributeFilter: ['class']});
      fontControl?.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !fontMenu.classList.contains('show')) return;
        event.preventDefault();
        fontMenu.classList.remove('show');
        fontToggle.focus({preventScroll: true});
      });
    }
    // Both existing toggle handlers stop bubbling. Close the other menu before either runs.
    const dismiss = event => {
      if (nav?.classList.contains('open') && !nav.contains(event.target)) closeNav();
      if (fontMenu?.classList.contains('show') && !fontControl?.contains(event.target)) {
        fontMenu.classList.remove('show');
      }
    };
    document.addEventListener('click', dismiss, true);
    document.addEventListener('focusin', dismiss);
  }

  // Observe the controls themselves, not the rows of the reports and market tables.
  function watchGroups(root, selector) {
    if (!root) return;
    const bound = new WeakSet();
    const scan = () => {
      for (const group of root.querySelectorAll(selector)) {
        if (bound.has(group) || group.querySelector('[role=tab]')) continue;
        bound.add(group);
        group.setAttribute('role', 'group');
        if (group.id === 'heatPvSwitch') group.setAttribute('aria-label', '熱力圖項目');
        if (group.classList.contains('ef-tabs')) {
          group.setAttribute('aria-label', 'ETF 觀察項目');
          continue; // ETF buttons already carry aria-pressed in their template.
        }
        const sync = () => {
          group.querySelectorAll('button').forEach(button => {
            const value = String(button.classList.contains('active'));
            if (button.getAttribute('aria-pressed') !== value) button.setAttribute('aria-pressed', value);
          });
        };
        sync();
        new MutationObserver(sync).observe(group, {
          attributes: true, attributeFilter: ['class'], childList: true, subtree: true
        });
      }
    };
    scan();
    new MutationObserver(scan).observe(root, {childList: true});
  }

  function init() {
    mountBackButton();
    navigationKeys();
    headerControls();
    watchGroups(document.getElementById('heat'), '#heatPvSwitch, .heat-weight-tabs');
    watchGroups(document.getElementById('etfFlow'), '.ef-tabs');
    watchGroups(document.getElementById('reports'), '.report-mode-tabs');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once: true});
  else init();
})();
