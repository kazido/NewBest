// True when animations are switched off, in the app or in Windows.
export const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";
