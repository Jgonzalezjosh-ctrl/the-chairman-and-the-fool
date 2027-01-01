// Shows the last used theme at once, before the rest of the app has loaded.
try {
  for (const [name, value] of Object.entries(JSON.parse(localStorage.getItem('theme')) ?? {})) document.documentElement.style.setProperty(name, value);
} catch { /* the original colours are used */ }
