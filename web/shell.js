// The sidebar (and the top bar on narrow screens), the same on every page.
// A page sets <body data-page="devices">, "brainrot", "flags" or "add" and loads this before its own script.
// Add device links to the add page (add.html, served at /add).
(function () {
  const page = document.body.dataset.page || '';
  const shell = document.querySelector('.shell');
  const nav = [
    { page: 'devices', href: './', icon: 'monitor', label: 'Devices' },
    { page: 'brainrot', href: 'behavior', icon: 'brain', label: 'Report' },
    { page: 'medal', href: 'medal', icon: 'medal', label: 'Medal' },
    { page: 'reward', href: 'reward', icon: 'gift', label: 'Reward' },
    { page: 'limits', href: 'limits', icon: 'sliders-horizontal', label: 'Limits' },
    { page: 'achievements', href: 'achievements', icon: 'award', label: 'Achievements' },
    { page: 'simulator', href: 'simulator', icon: 'flask-conical', label: 'Simulator' },
    { page: 'flags', href: 'flags', icon: 'flag', label: 'Flags' },
  ];
  const cur = (n) => (n.page === page ? ' on" aria-current="page' : '');
  const add = (cls, inner) => `<a class="${cls}${cur({ page: 'add' })}" href="add" aria-label="Add device" title="Add device">${inner}</a>`;

  shell.insertAdjacentHTML('afterbegin', `
  <aside class="rail" aria-label="Primary navigation">
    <div class="rail-top"><a class="rbtn logo" href="./" id="logo" aria-label="Command Center" title="Command Center"><i data-lucide="radar"></i></a></div>
    <nav>${nav.map((n) => `<a class="rbtn${cur(n)}" href="${n.href}" aria-label="${n.label}" title="${n.label}"><i data-lucide="${n.icon}"></i></a>`).join('')}
      ${add('rbtn', '<i data-lucide="plus"></i>')}</nav>
    <div><span class="rbtn me" id="me" role="img" aria-label="Signed in"></span></div>
    <div class="rail-end"><button class="rbtn logout" type="button" aria-label="Sign out" title="Sign out"><i data-lucide="log-out"></i></button></div>
  </aside>
  <header class="mhead">
    <a class="brand" href="./"><span><i data-lucide="radar"></i></span>Command Center</a>
    <div class="acts">
      ${nav.map((n) => `<a class="rbtn${cur(n)}" href="${n.href}" aria-label="${n.label}" title="${n.label}"><i data-lucide="${n.icon}"></i></a>`).join('')}
      ${add('rbtn', '<i data-lucide="plus"></i>')}
      <button class="rbtn logout" type="button" aria-label="Sign out" title="Sign out"><i data-lucide="log-out"></i></button>
    </div>
  </header>`);

  document.querySelectorAll('.logout').forEach((b) => b.addEventListener('click', async () => {
    await fetch('https://auth.situs.id/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
    location.reload();
  }));

  window.ccShell = {
    // Initials of the signed-in account in the rail; the full address on hover.
    setMe(email) {
      if (!email) return;
      const me = document.getElementById('me');
      me.textContent = email.split('@')[0].replace(/[^a-z0-9]/gi, '').slice(0, 2) || '?';
      me.title = email;
      me.setAttribute('aria-label', `Signed in as ${email}`);
    },
    setSummary(text) { document.getElementById('logo').title = `Command Center · ${text}`; },
  };
  if (window.lucide) lucide.createIcons();
})();
