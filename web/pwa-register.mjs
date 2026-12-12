if ("serviceWorker" in navigator) {
  const register = () => {
    navigator.serviceWorker.register("./service-worker.mjs", { type: "module" }).catch((error) => {
      console.warn("Could not register the installable game shell", error);
    });
  };
  if (document.body.hasAttribute("data-local-assets") && document.body.dataset.phase !== "armed") {
    window.addEventListener("rally-shell-prepared", register, { once: true });
  } else {
    register();
  }
}
