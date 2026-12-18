const rewards = document.body.dataset.page === 'reward';
const devicePicker = document.getElementById('progressDevice');
const medalList = document.getElementById('medalList');
const progressStatus = document.getElementById('progressStatus');
const brainProgress = document.getElementById('brainProgress');
const rewardList = document.getElementById('rewardList');
const redeemStatus = document.getElementById('redeemStatus');
const historyPanel = document.getElementById('redeemHistory');
let pending;
let openMedalGroups = new Set(['productive']);

async function loadProgress(device) {
  pending?.abort();
  const request = new AbortController();
  pending = request;
  progressStatus.textContent = rewards ? 'Loading points…' : 'Loading medals…';
  if (brainProgress) brainProgress.hidden = true;
  if (historyPanel) historyPanel.hidden = true;
  if (medalList?.children.length) {
    openMedalGroups = new Set(Array.from(medalList.querySelectorAll('details[open]'), (d) => d.dataset.group));
  }
  medalList?.replaceChildren();
  rewardList?.replaceChildren();

  try {
    const query = new URLSearchParams({ device });
    const response = await fetch(`api/${rewards ? 'reward' : 'medal'}?${query}`, { cache: 'no-store', signal: request.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (request.signal.aborted) return;

    ccShell.setMe(data.me.email);
    devicePicker.replaceChildren(...data.devices.map((d) => new Option(d.name, d.id)));
    if (data.device) {
      devicePicker.value = data.device;
    } else {
      devicePicker.add(new Option('No PCs yet'));
    }
    devicePicker.disabled = data.devices.length < 2;

    if (rewards) {
      progressStatus.textContent = data.device ? `${data.points.toLocaleString()} available` : 'Add a PC to start earning points.';
      document.getElementById('brainBreakdown').textContent =
        `${data.productivityPoints} from productivity · ${data.medalPoints} from medals · ${data.spent} spent`;
      document.getElementById('nextPoint').value = data.minutesTowardNext;
      document.getElementById('nextPointMinutes').textContent = `${data.minutesTowardNext} / 60 min`;
      brainProgress.hidden = !data.device;

      const rewardTemplate = document.getElementById('rewardItem');
      rewardList.replaceChildren(...data.rewards.map((reward) => {
        const row = rewardTemplate.content.cloneNode(true);
        row.querySelector('i').dataset.lucide = reward.icon;
        row.querySelector('strong').textContent = reward.label;
        row.querySelector('.reward-cost').textContent = `${reward.cost} BP`;
        const button = row.querySelector('button');
        button.dataset.reward = reward.id;
        button.dataset.label = reward.label;
        button.dataset.cost = reward.cost;
        button.disabled = !data.device || data.points < reward.cost;
        button.setAttribute('aria-label', `Redeem ${reward.label} for ${reward.cost} Brain Points`);
        return row;
      }));

      const receiptTemplate = document.getElementById('rewardReceipt');
      document.getElementById('receiptList').replaceChildren(...data.history.map((receipt) => {
        const row = receiptTemplate.content.cloneNode(true);
        row.querySelector('strong').textContent = receipt.label;
        row.querySelector('.reward-cost').textContent = `${receipt.cost} BP spent`;
        const time = row.querySelector('time');
        const date = new Date(receipt.ts * 1000);
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleDateString();
        return row;
      }));
      historyPanel.hidden = !data.history.length;
    } else {
      document.getElementById('medalBonus').textContent = `Earn ${data.pointsPerMedal} Brain Points the first time you unlock each medal.`;
      const medals = data.groups.flatMap((g) => g.items);
      progressStatus.textContent = data.device
        ? `${medals.filter((m) => m.unlocked_on).length} of ${medals.length} unlocked`
        : 'Add a PC to start earning medals.';

      const groupTemplate = document.getElementById('medalGroup');
      const cardTemplate = document.getElementById('medalCard');
      medalList.replaceChildren(...data.groups.map((group) => {
        const section = groupTemplate.content.cloneNode(true);
        const disclosure = section.querySelector('details');
        disclosure.open = openMedalGroups.has(group.key);
        disclosure.dataset.group = group.key;
        section.querySelector('.medal-group-title').textContent = group.label;
        const count = group.items.filter((m) => m.unlocked_on).length;
        const total = group.unit ? ` · ${Math.floor(group.total / group.scale).toLocaleString()} ${group.unit} recorded` : '';
        section.querySelector('.medal-group-progress').textContent = `${count} of ${group.items.length} unlocked${total}`;
        const requirement = section.querySelector('.medal-group-requirement');
        requirement.hidden = !group.requirement;
        requirement.textContent = group.requirement || '';
        section.querySelector('.medal-grid').replaceChildren(...group.items.map((medal) => {
          const card = cardTemplate.content.cloneNode(true);
          card.querySelector('h2').textContent = medal.label;
          const description = card.querySelector('p');
          description.hidden = !medal.description;
          description.textContent = medal.description || '';
          const state = card.querySelector('.medal-state');
          state.textContent = medal.unlocked_on ? 'Unlocked' : data.device ? 'Locked' : 'Available';
          if (medal.unlocked_on) {
            state.classList.add('ok');
            const date = card.querySelector('time');
            date.dateTime = medal.unlocked_on;
            date.textContent = `First earned ${medal.unlocked_on}`;
            date.hidden = false;
          }
          return card;
        }));
        return section;
      }));
    }
    if (window.lucide) lucide.createIcons();
  } catch (error) {
    if (!request.signal.aborted) {
      devicePicker.disabled = devicePicker.options.length < 2;
      progressStatus.textContent = `Could not load ${rewards ? 'points' : 'medals'} (${error.message}).`;
    }
  }
}

devicePicker.addEventListener('change', () => {
  if (redeemStatus) redeemStatus.hidden = true;
  const url = new URL(location.href);
  url.searchParams.set('device', devicePicker.value);
  history.replaceState(null, '', url);
  loadProgress(devicePicker.value);
});

rewardList?.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-reward]');
  if (!button || button.disabled) return;
  const { reward, label, cost } = button.dataset;
  const device = devicePicker.value;
  const name = devicePicker.selectedOptions[0].textContent;
  if (!window.confirm(`Spend ${cost} Brain Points from ${name} on ${label}?`)) return;

  devicePicker.disabled = true;
  rewardList.querySelectorAll('button').forEach((item) => { item.disabled = true; });
  redeemStatus.hidden = false;
  redeemStatus.textContent = 'Redeeming…';
  try {
    const key = `cc:reward:${device}:${reward}`;
    const requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
    sessionStorage.setItem(key, requestId);
    const response = await fetch('api/reward', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device, reward, request_id: requestId, cost: Number(cost) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    sessionStorage.removeItem(key);
    redeemStatus.textContent = `Redeemed ${result.label} for ${result.cost} Brain Points.`;
  } catch (error) {
    redeemStatus.textContent = `Could not confirm redemption. ${error.message}`;
  }
  await loadProgress(device);
});

loadProgress(new URLSearchParams(location.search).get('device') || '');
