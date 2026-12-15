const form = document.querySelector('form');
const input = document.getElementById('pin');
const button = document.querySelector('button');
const status = document.querySelector('[role="status"]');
const args = new URLSearchParams(location.hash.slice(1));
const token = args.get('pair');

async function connect(code) {
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = '正在连接…';
  status.textContent = '';
  try {
    const response = await fetch('/lan/pair', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({code}), redirect: 'error',
    });
    const result = await response.json();
    if (response.ok && result.ok) {
      location.reload();
      return;
    }
    status.textContent = result.error || '配对未成功，请重试。';
  } catch {
    status.textContent = '连接失败。请检查 Wi-Fi 和电脑上的谷地工坊。';
  }
  button.disabled = false;
  button.textContent = '查看地图';
}
form.addEventListener('submit', e => { e.preventDefault(); void connect(input.value.trim()); });
if (token) {
  history.replaceState(null, '', location.pathname + location.search);
  void connect(token);
}
