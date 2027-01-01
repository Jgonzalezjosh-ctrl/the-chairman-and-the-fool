const form = document.querySelector('form');
const problem = document.querySelector('.error');
const button = document.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  problem.textContent = '';
  try {
    const response = await fetch('/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: document.getElementById('password').value }),
    });
    if (response.ok) { location.href = '/'; return; }
    problem.textContent = (await response.json().catch(() => ({}))).error ?? 'That did not work. Please try again.';
  } catch {
    problem.textContent = 'The app is not answering. Check the internet connection.';
  }
  button.disabled = false;
});
