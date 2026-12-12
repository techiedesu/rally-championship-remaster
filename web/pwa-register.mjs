if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./service-worker.mjs", { type: "module" }).catch((error) => {
    console.warn("Could not register the installable game shell", error);
  });
}
