import { HandTracker } from "./handTracker.js";
import { ModeRegistry } from "./actions.js";
import { createGlobe3DMode } from "./modes/globe3d.js";
import { createAirDrawMode } from "./modes/airDraw.js";
import { createPortalShapesMode } from "./modes/portalShapes.js";
import { createAngryHandMode } from "./modes/angryHand.js";
import { createFlappyHandMode } from "./modes/flappyHand.js";
import { createGestureReactionsMode } from "./modes/gestureReactions.js";
import { createVideoControllerMode } from "./modes/videoController.js";
import { createAirThereminMode } from "./modes/airTheremin.js";
import { createFruitNinjaMode } from "./modes/fruitNinja.js";
import { createVirtualDJMode } from "./modes/virtualDJ.js";
import { createGravityParticlesMode } from "./modes/gravityParticles.js";
import { createPottery3DMode } from "./modes/pottery3d.js";
import { createIronManSlidesMode } from "./modes/ironManSlides.js";
import { createNeonPianoMode } from "./modes/neonPiano.js";
import { createLaserDeflectMode } from "./modes/laserDeflect.js";
import { createColorSplashMode } from "./modes/colorSplash.js";
import { createBalloonPopMode } from "./modes/balloonPop.js";
import { createMemoryCardsMode } from "./modes/memoryCards.js";

// DOM references
const cameraVideo = document.getElementById("cameraVideo");
const skeletonCanvas = document.getElementById("skeletonCanvas");
const modeLayer = document.getElementById("modeLayer");
const modeExtras = document.getElementById("modeExtras");
const modeListEl = document.getElementById("modeList");
const modeHintEl = document.getElementById("modeHint");

const cameraSelect = document.getElementById("cameraSelect");
const flipCameraBtn = document.getElementById("flipCameraBtn");
const toggleSkeletonBtn = document.getElementById("toggleSkeletonBtn");
const fullscreenBtn = document.getElementById("fullscreenBtn");

const engineStatusDot = document.getElementById("engineStatusDot");
const gestureDisplay = document.getElementById("gestureDisplay");
const leftHandBadge = document.getElementById("leftHandBadge");
const rightHandBadge = document.getElementById("rightHandBadge");
const fpsDisplay = document.getElementById("fpsDisplay");

const overlayBanner = document.getElementById("overlayBanner");
const bannerSpinner = document.getElementById("bannerSpinner");
const bannerTitle = document.getElementById("bannerTitle");
const bannerMessage = document.getElementById("bannerMessage");
const bannerRetryBtn = document.getElementById("bannerRetryBtn");
const toastEl = document.getElementById("toast");

let toastTimer = null;
function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add("hidden");
  }, 1900);
}

// Initialize Hand Tracking Core Engine
const tracker = new HandTracker({
  videoEl: cameraVideo,
  canvasEl: skeletonCanvas,
});

// Initialize Plugin / Mode Registry
const registry = new ModeRegistry({
  containerEl: modeLayer,
  extrasEl: modeExtras,
  videoEl: cameraVideo,
  notify: showToast,
});

// Register built-in modes (add future plugins right here!)
registry.register(createGlobe3DMode());
registry.register(createAirDrawMode());
registry.register(createPortalShapesMode());
registry.register(createAngryHandMode());
registry.register(createFlappyHandMode());
registry.register(createGestureReactionsMode());
registry.register(createVideoControllerMode());
registry.register(createAirThereminMode());
registry.register(createFruitNinjaMode());
registry.register(createVirtualDJMode());
registry.register(createGravityParticlesMode());
registry.register(createPottery3DMode());
registry.register(createIronManSlidesMode());
registry.register(createNeonPianoMode());
registry.register(createLaserDeflectMode());
registry.register(createColorSplashMode());
registry.register(createBalloonPopMode());
registry.register(createMemoryCardsMode());

function renderModeMenu() {
  const activeId = registry.getActive()?.id;
  modeListEl.innerHTML = "";
  for (const mode of registry.getAll()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `mode-btn${mode.id === activeId ? " active" : ""}`;
    btn.innerHTML = `<span class="mode-icon">${mode.icon || "⚡"}</span><span>${mode.name}</span>`;
    btn.addEventListener("click", () => {
      registry.switchTo(mode.id);
    });
    modeListEl.appendChild(btn);
  }
}

registry.onChange((mode) => {
  renderModeMenu();
  modeHintEl.textContent = mode.hint || "";
  showToast(`تم التبديل إلى: ${mode.name}`);
});

// Forward Core Gesture Events to active mode
const GESTURE_EVENTS = [
  "pinch",
  "open_palm",
  "fist",
  "thumbs_up",
  "thumbs_down",
  "pinky_up",
  "rock_on",
  "ok_sign",
  "finger_gun",
  "two_fingers",
  "pointing",
  "hand_velocity",
];

for (const eventName of GESTURE_EVENTS) {
  tracker.addEventListener(eventName, (e) => {
    registry.handleGesture(eventName, e.detail);
  });
}

// Per-frame HUD + Mode update
tracker.addEventListener("frame", (e) => {
  const { hands, fps } = e.detail;
  fpsDisplay.textContent = String(fps);

  const hasLeft = hands.some((h) => h.handedness === "Left");
  const hasRight = hands.some((h) => h.handedness === "Right");
  leftHandBadge.dataset.active = String(hasLeft);
  rightHandBadge.dataset.active = String(hasRight);

  if (hands.length === 0) {
    gestureDisplay.textContent = "—";
  } else {
    const labels = hands
      .map((h) =>
        h.primaryGesture !== "none"
          ? `${h.handedness[0]}:${h.primaryGesture}`
          : `${h.handedness[0]}:idle`
      )
      .join(" | ");
    gestureDisplay.textContent = labels;
  }

  registry.handleFrame(e.detail);
});

// Populate camera dropdown (supports Iriun Webcam and hot-swapping)
tracker.addEventListener("cameras", (e) => {
  const { cameras, activeDeviceId } = e.detail;
  cameraSelect.innerHTML = "";
  if (!cameras.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "لا توجد كاميرات متصلة";
    cameraSelect.appendChild(opt);
    return;
  }
  cameras.forEach((cam, idx) => {
    const opt = document.createElement("option");
    opt.value = cam.deviceId;
    opt.textContent = cam.label || `كاميرا ${idx + 1}`;
    if (cam.deviceId === activeDeviceId) opt.selected = true;
    cameraSelect.appendChild(opt);
  });
});

cameraSelect.addEventListener("change", async () => {
  const deviceId = cameraSelect.value;
  if (!deviceId) return;
  try {
    showToast("جاري تغيير الكاميرا...");
    await tracker.startCamera(deviceId);
    showToast("تم الاتصال بالكاميرا");
  } catch (err) {
    console.error("Camera switch error:", err);
    showToast("تعذر فتح هذه الكاميرا");
  }
});

// Flip front / rear camera (ideal for phones & tablets)
if (flipCameraBtn) {
  flipCameraBtn.addEventListener("click", async () => {
    try {
      const mode = await tracker.flipCamera();
      showToast(mode === "environment" ? "تم التبديل للكاميرا الخلفية" : "تم التبديل للكاميرا الأمامية");
    } catch (err) {
      console.error("Flip camera error:", err);
      showToast("تعذر قلب الكاميرا على هذا الجهاز");
    }
  });
}

// Skeleton toggle
toggleSkeletonBtn.addEventListener("click", () => {
  const next = !tracker.showSkeleton;
  tracker.setShowSkeleton(next);
  toggleSkeletonBtn.classList.toggle("active", next);
});

// Fullscreen toggle
fullscreenBtn.addEventListener("click", async () => {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
      fullscreenBtn.querySelector("span").textContent = "خروج";
    } else {
      await document.exitFullscreen();
      fullscreenBtn.querySelector("span").textContent = "ملء الشاشة";
    }
  } catch {
    showToast("المتصفح لا يسمح بملء الشاشة هنا");
  }
});

document.addEventListener("fullscreenchange", () => {
  const label = fullscreenBtn.querySelector("span");
  if (label) {
    label.textContent = document.fullscreenElement ? "خروج" : "ملء الشاشة";
  }
});

window.addEventListener("resize", () => {
  tracker.resize();
  registry.handleResize(window.innerWidth, window.innerHeight);
});

// Boot sequence
async function boot() {
  overlayBanner.classList.remove("hidden");
  bannerSpinner.classList.remove("hidden");
  bannerRetryBtn.classList.add("hidden");
  bannerTitle.textContent = "جاري تشغيل محرك تتبع اليد...";
  bannerMessage.textContent = "يرجى السماح بالوصول إلى الكاميرا لتحميل MediaPipe HandLandmarker.";
  engineStatusDot.className = "status-dot";

  try {
    await tracker.init();
    engineStatusDot.className = "status-dot ready";
    overlayBanner.classList.add("hidden");
    // Activate the first registered mode by default
    registry.switchTo("globe3d");
    renderModeMenu();
  } catch (err) {
    console.error("Engine boot failed:", err);
    engineStatusDot.className = "status-dot error";
    bannerSpinner.classList.add("hidden");
    bannerTitle.textContent = "تعذر تشغيل الكاميرا أو النموذج";
    bannerMessage.textContent =
      "تأكد من فتح الصفحة عبر خادم محلي (localhost) والسماح بصلاحية الكاميرا والاتصال بالإنترنت لتحميل MediaPipe.";
    bannerRetryBtn.classList.remove("hidden");
  }
}

bannerRetryBtn.addEventListener("click", boot);

// Expose for quick console debugging / future extensions
window.GestureCore = {
  tracker,
  registry,
};

boot();
