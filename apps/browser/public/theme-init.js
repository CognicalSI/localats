(() => {
  let theme;
  try { theme = localStorage.getItem("localats-color-scheme"); } catch {}
  if (theme !== "light" && theme !== "dark") theme = new URLSearchParams(location.search).get("theme");
  if (theme === "light" || theme === "dark") document.querySelector('meta[name="color-scheme"]').content = theme;
})();
