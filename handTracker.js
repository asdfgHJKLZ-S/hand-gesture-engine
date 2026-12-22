import {
  FilesetResolver,
  HandLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";

const WASM_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

// Standard MediaPipe 21-landmark hand skeleton connections
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [5, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [9, 13], [13, 14], [14, 15], [15, 16],// Ring
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20], // Pinky & palm
];

const HAND_COLORS = {
  Left: {
    primary: "#22d3ee",
    glow: "rgba(34, 211, 238, 0.45)",
    box: "rgba(34, 211, 238, 0.72)",
  },
  Right: {
    primary: "#c084fc",
    glow: "rgba(192, 132, 252, 0.45)",
    box: "rgba(192, 132, 252, 0.72)",
  },
};

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function getCoverTransform(videoWidth, videoHeight, viewWidth, viewHeight) {
  if (!videoWidth || !videoHeight || !viewWidth || !viewHeight) {
    return { scale: 1, offsetX: 0, offsetY: 0, drawW: viewWidth, drawH: viewHeight };
  }
  const videoAspect = videoWidth / videoHeight;
  const viewAspect = viewWidth / viewHeight;

  let drawW, drawH, offsetX, offsetY;
  if (videoAspect > viewAspect) {
    drawH = viewHeight;
    drawW = viewHeight * videoAspect;
    offsetX = (viewWidth - drawW) / 2;
    offsetY = 0;
  } else {
    drawW = viewWidth;
    drawH = viewWidth / videoAspect;
    offsetX = 0;
    offsetY = (viewHeight - drawH) / 2;
  }
  return { drawW, drawH, offsetX, offsetY };
}

/**
 * Core Hand Tracking & Gesture Recognition Engine.
 * Emits standard DOM CustomEvents:
 *  - "frame"         -> { hands, fps, dt, width, height, timestamp }
 *  - "pinch"         -> { handedness, x, y, distance, strength, indexTip, thumbTip, hand }
 *  - "open_palm"     -> { handedness, center, hand }
 *  - "fist"          -> { handedness, center, hand }
 *  - "thumbs_up"     -> { handedness, tip, center, hand }
 *  - "thumbs_down"   -> { handedness, tip, center, hand }
 *  - "pinky_up"      -> { handedness, tip, center, hand }
 *  - "rock_on"       -> { handedness, indexTip, pinkyTip, center, hand }
 *  - "ok_sign"       -> { handedness, x, y, radius, center, hand }
 *  - "finger_gun"    -> { handedness, tip, dirX, dirY, hand }
 *  - "two_fingers"   -> { handedness, x, y, tip, center, hand }
 *  - "pointing"      -> { handedness, x, y, tip, hand }
 *  - "hand_velocity" -> { handedness, vx, vy, speed, direction, hand }
 *  - "cameras"       -> { cameras, activeDeviceId }
 */
export class HandTracker extends EventTarget {
  constructor({ videoEl, canvasEl }) {
    super();
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext("2d");

    this.handLandmarker = null;
    this.stream = null;
    this.activeDeviceId = localStorage.getItem("gestureCore.cameraId") || "";
    this.facingMode = "user";
    this.isMirrored = true;
    this.running = false;
    this.rafId = null;
    this.showSkeleton = true;

    this.viewWidth = window.innerWidth;
    this.viewHeight = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.lastVideoTime = -1;
    this.lastFrameTime = performance.now();
    this.fps = 0;
    this._fpsSamples = [];

    // Per-hand tracking memory for velocity and gesture hysteresis
    this.handMemory = new Map();
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async init() {
    this.resize();
    const vision = await FilesetResolver.forVisionTasks(WASM_URL);
    this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.5,
    });

    await this.startCamera(this.activeDeviceId || undefined);
    await this.listCameras();
    this.start();
  }

  resize() {
    this.viewWidth = window.innerWidth;
    this.viewHeight = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvasEl.width = Math.round(this.viewWidth * this.dpr);
    this.canvasEl.height = Math.round(this.viewHeight * this.dpr);
    this.canvasEl.style.width = `${this.viewWidth}px`;
    this.canvasEl.style.height = `${this.viewHeight}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  async listCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((d) => d.kind === "videoinput");
    this.emit("cameras", {
      cameras,
      activeDeviceId: this.activeDeviceId,
    });
    return cameras;
  }

  async startCamera(deviceId, preferredFacingMode = null) {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }

    const facing = preferredFacingMode || this.facingMode || "user";
    const videoConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
    };

    if (deviceId) {
      videoConstraints.deviceId = { exact: deviceId };
    } else {
      videoConstraints.facingMode = { ideal: facing };
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });
    } catch (err) {
      // Fallback if saved deviceId is unplugged (e.g., Iriun not open right now)
      if (deviceId) {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: facing } },
          audio: false,
        });
      } else {
        throw err;
      }
    }

    this.stream = stream;
    this.videoEl.srcObject = stream;
    await this.videoEl.play();

    const activeTrack = stream.getVideoTracks()[0];
    const settings = activeTrack?.getSettings?.() || {};
    const trackLabel = (activeTrack?.label || "").toLowerCase();
    const detectedRear =
      settings.facingMode === "environment" ||
      preferredFacingMode === "environment" ||
      trackLabel.includes("back") ||
      trackLabel.includes("rear");

    this.facingMode = detectedRear ? "environment" : "user";
    this.isMirrored = !detectedRear;
    this.videoEl.classList.toggle("rear", !this.isMirrored);

    this.activeDeviceId = settings.deviceId || deviceId || "";
    if (this.activeDeviceId) {
      localStorage.setItem("gestureCore.cameraId", this.activeDeviceId);
    }

    this.lastVideoTime = -1;
    await this.listCameras();
  }

  async flipCamera() {
    const nextFacing = this.facingMode === "user" ? "environment" : "user";
    await this.startCamera(null, nextFacing);
    return nextFacing;
  }

  setShowSkeleton(visible) {
    this.showSkeleton = Boolean(visible);
    if (!this.showSkeleton) {
      this.ctx.clearRect(0, 0, this.viewWidth, this.viewHeight);
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = performance.now();
    const tick = (now) => {
      if (!this.running) return;
      this.processFrame(now);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }

  /**
   * Convert a raw MediaPipe normalized landmark (0..1) into mirrored screen pixels
   * matching the `object-fit: cover` + `scaleX(-1)` video layer.
   */
  toScreenPoint(landmark, cover) {
    const mappedX = this.isMirrored ? 1 - landmark.x : landmark.x;
    const x = cover.offsetX + mappedX * cover.drawW;
    const y = cover.offsetY + landmark.y * cover.drawH;
    return {
      x,
      y,
      nx: x / this.viewWidth,
      ny: y / this.viewHeight,
      z: landmark.z,
    };
  }

  detectGesturesForHand(rawLandmarks, screenLandmarks, handedness, now) {
    const wrist = rawLandmarks[0];
    const thumbTip = rawLandmarks[4];
    const thumbIp = rawLandmarks[3];
    const indexMcp = rawLandmarks[5];
    const indexPip = rawLandmarks[6];
    const indexTip = rawLandmarks[8];
    const middleMcp = rawLandmarks[9];
    const middlePip = rawLandmarks[10];
    const middleTip = rawLandmarks[12];
    const ringPip = rawLandmarks[14];
    const ringTip = rawLandmarks[16];
    const pinkyMcp = rawLandmarks[17];
    const pinkyPip = rawLandmarks[18];
    const pinkyTip = rawLandmarks[20];

    // Palm reference size so thresholds stay consistent regardless of camera distance
    const palmSize = Math.max(dist2D(wrist, middleMcp), 0.04);

    // Determine finger extension using distance from wrist vs PIP joint
    const isExtended = (tip, pip, margin = 1.1) =>
      dist2D(wrist, tip) > dist2D(wrist, pip) * margin;

    const indexExtended = isExtended(indexTip, indexPip, 1.08);
    const middleExtended = isExtended(middleTip, middlePip, 1.08);
    const ringExtended = isExtended(ringTip, ringPip, 1.06);
    const pinkyExtended = isExtended(pinkyTip, pinkyPip, 1.06);

    // Thumb extension measured against pinky MCP & index MCP
    const thumbExtended =
      dist2D(thumbTip, pinkyMcp) > dist2D(thumbIp, pinkyMcp) * 1.08 &&
      dist2D(thumbTip, indexMcp) > palmSize * 0.42;

    // Pinch distance (index tip to thumb tip) normalized by palm size
    const rawPinchDist = dist2D(thumbTip, indexTip);
    const normalizedPinchDist = rawPinchDist / palmSize;

    const prev = this.handMemory.get(handedness) || {
      wasPinching: false,
      lastCenter: null,
      lastTime: now,
      vx: 0,
      vy: 0,
    };

    // Hysteresis for rock-solid pinch detection
    const pinchThreshold = prev.wasPinching ? 0.44 : 0.34;
    const isPinching = normalizedPinchDist < pinchThreshold;
    const pinchStrength = Math.max(
      0,
      Math.min(1, 1 - (normalizedPinchDist - 0.15) / 0.5)
    );

    // Palm center in screen pixels
    const palmIndices = [0, 5, 9, 13, 17];
    const center = palmIndices.reduce(
      (acc, i) => ({
        x: acc.x + screenLandmarks[i].x / palmIndices.length,
        y: acc.y + screenLandmarks[i].y / palmIndices.length,
      }),
      { x: 0, y: 0 }
    );
    center.nx = center.x / this.viewWidth;
    center.ny = center.y / this.viewHeight;

    // Hand velocity (pixels / second, smoothed)
    const dt = Math.max((now - prev.lastTime) / 1000, 0.008);
    let vx = 0;
    let vy = 0;
    if (prev.lastCenter && dt < 0.25) {
      const rawVx = (center.x - prev.lastCenter.x) / dt;
      const rawVy = (center.y - prev.lastCenter.y) / dt;
      const alpha = 0.38;
      vx = prev.vx * (1 - alpha) + rawVx * alpha;
      vy = prev.vy * (1 - alpha) + rawVy * alpha;
    }
    const speed = Math.hypot(vx, vy);
    const direction = {
      x: speed > 1 ? vx / speed : 0,
      y: speed > 1 ? vy / speed : 0,
      angle: Math.atan2(vy, vx),
    };

    // Save memory
    this.handMemory.set(handedness, {
      wasPinching: isPinching,
      lastCenter: { x: center.x, y: center.y },
      lastTime: now,
      vx,
      vy,
    });

    // Gesture classification
    const extendedCount = [
      indexExtended,
      middleExtended,
      ringExtended,
      pinkyExtended,
    ].filter(Boolean).length;

    const isOkSign =
      isPinching && middleExtended && ringExtended && pinkyExtended;
    const isOpenPalm = extendedCount === 4 && thumbExtended && !isPinching;
    const isThumbsUp =
      extendedCount === 0 &&
      !isPinching &&
      thumbTip.y < indexMcp.y - palmSize * 0.25 &&
      thumbTip.y < wrist.y - palmSize * 0.48;
    const isThumbsDown =
      extendedCount === 0 &&
      !isPinching &&
      thumbTip.y > indexMcp.y + palmSize * 0.22 &&
      thumbTip.y > wrist.y + palmSize * 0.36;
    const isFist =
      extendedCount === 0 && !isPinching && !isThumbsUp && !isThumbsDown;
    const isRockOn =
      indexExtended && pinkyExtended && !middleExtended && !ringExtended && !isPinching;
    const isPinkyUp =
      pinkyExtended && !indexExtended && !middleExtended && !ringExtended && !isPinching;
    // Also detects pinky raised while thumb+index are busy shaping a portal
    const isPinkyRaised =
      pinkyExtended && !middleExtended && !ringExtended;
    const isTwoFingers =
      indexExtended && middleExtended && !ringExtended && !pinkyExtended && !isPinching;
    const isFingerGun =
      indexExtended && thumbExtended && !middleExtended && !ringExtended && !pinkyExtended && !isPinching;
    const isPointing =
      indexExtended && !middleExtended && !ringExtended && !pinkyExtended && !isPinching && !isFingerGun;

    // Pinch midpoint in screen coordinates
    const sThumb = screenLandmarks[4];
    const sIndex = screenLandmarks[8];
    const sIndexPip = screenLandmarks[6];
    const sMiddle = screenLandmarks[12];
    const sPinky = screenLandmarks[20];
    const pinchPoint = {
      x: (sThumb.x + sIndex.x) / 2,
      y: (sThumb.y + sIndex.y) / 2,
      nx: (sThumb.nx + sIndex.nx) / 2,
      ny: (sThumb.ny + sIndex.ny) / 2,
    };

    // Direction vector for finger_gun laser
    const gdx = sIndex.x - sIndexPip.x;
    const gdy = sIndex.y - sIndexPip.y;
    const gLen = Math.hypot(gdx, gdy) || 1;

    const gestures = [];
    if (isOkSign) gestures.push("ok_sign");
    else if (isPinching) gestures.push("pinch");
    if (isThumbsUp) gestures.push("thumbs_up");
    if (isThumbsDown) gestures.push("thumbs_down");
    if (isPinkyUp) gestures.push("pinky_up");
    if (isRockOn) gestures.push("rock_on");
    if (isFingerGun) gestures.push("finger_gun");
    if (isOpenPalm) gestures.push("open_palm");
    if (isFist) gestures.push("fist");
    if (isTwoFingers) gestures.push("two_fingers");
    if (isPointing) gestures.push("pointing");

    const primaryGesture = gestures[0] || "none";

    return {
      handedness,
      landmarks: screenLandmarks,
      rawLandmarks,
      bbox: this.computeBBox(screenLandmarks),
      center,
      palmSize,
      velocity: { vx, vy, speed, direction },
      pinch: {
        active: isPinching,
        distance: normalizedPinchDist,
        rawDistance: rawPinchDist,
        strength: pinchStrength,
        x: pinchPoint.x,
        y: pinchPoint.y,
        nx: pinchPoint.nx,
        ny: pinchPoint.ny,
        indexTip: sIndex,
        thumbTip: sThumb,
      },
      okSign: {
        active: isOkSign,
        x: pinchPoint.x,
        y: pinchPoint.y,
        radius: Math.max(24, palmSize * this.viewWidth * 0.24),
      },
      rockOn: {
        active: isRockOn,
        indexTip: sIndex,
        pinkyTip: sPinky,
      },
      fingerGun: {
        active: isFingerGun,
        tip: sIndex,
        dirX: gdx / gLen,
        dirY: gdy / gLen,
      },
      pointing: {
        active: isPointing || isFingerGun,
        x: sIndex.x,
        y: sIndex.y,
        nx: sIndex.nx,
        ny: sIndex.ny,
        tip: sIndex,
      },
      twoFingers: {
        active: isTwoFingers,
        x: (sIndex.x + sMiddle.x) / 2,
        y: (sIndex.y + sMiddle.y) / 2,
        tip: sIndex,
      },
      thumbsUp: isThumbsUp,
      thumbsDown: isThumbsDown,
      pinkyUp: isPinkyUp,
      pinkyRaised: isPinkyRaised,
      openPalm: isOpenPalm,
      fist: isFist,
      gestures,
      primaryGesture,
      fingers: {
        thumb: thumbExtended,
        index: indexExtended,
        middle: middleExtended,
        ring: ringExtended,
        pinky: pinkyExtended,
      },
    };
  }

  computeBBox(points) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = 16;
    return {
      x: minX - pad,
      y: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    };
  }

  processFrame(now) {
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.1);
    this.lastFrameTime = now;

    // Smooth FPS counter
    if (dt > 0) {
      this._fpsSamples.push(1 / dt);
      if (this._fpsSamples.length > 20) this._fpsSamples.shift();
      this.fps = Math.round(
        this._fpsSamples.reduce((a, b) => a + b, 0) / this._fpsSamples.length
      );
    }

    if (
      !this.handLandmarker ||
      !this.videoEl ||
      this.videoEl.readyState < 2
    ) {
      return;
    }

    let hands = [];
    if (this.videoEl.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = this.videoEl.currentTime;
      const result = this.handLandmarker.detectForVideo(this.videoEl, now);
      const cover = getCoverTransform(
        this.videoEl.videoWidth,
        this.videoEl.videoHeight,
        this.viewWidth,
        this.viewHeight
      );

      const seenHands = new Set();
      if (result.landmarks?.length) {
        for (let i = 0; i < result.landmarks.length; i++) {
          const raw = result.landmarks[i];
          const rawLabel =
            result.handedness?.[i]?.[0]?.categoryName || "Right";
          // Flip MediaPipe label only when the front camera is mirrored
          const handedness = this.isMirrored
            ? rawLabel === "Left" ? "Right" : "Left"
            : rawLabel;
          seenHands.add(handedness);

          const screen = raw.map((pt) => this.toScreenPoint(pt, cover));
          const hand = this.detectGesturesForHand(raw, screen, handedness, now);
          hands.push(hand);
        }
      }

      // Clear stale memory for hands that left frame
      for (const key of this.handMemory.keys()) {
        if (!seenHands.has(key)) this.handMemory.delete(key);
      }

      this._lastHands = hands;
      this.emitGestureEvents(hands);
    } else {
      hands = this._lastHands || [];
    }

    // Draw skeleton overlay
    if (this.showSkeleton) {
      this.drawSkeleton(hands);
    } else {
      this.ctx.clearRect(0, 0, this.viewWidth, this.viewHeight);
    }

    // Emit unified per-frame state
    this.emit("frame", {
      hands,
      fps: this.fps,
      dt,
      width: this.viewWidth,
      height: this.viewHeight,
      timestamp: now,
    });
  }

  emitGestureEvents(hands) {
    for (const hand of hands) {
      if (hand.pinch.active) {
        this.emit("pinch", {
          handedness: hand.handedness,
          x: hand.pinch.x,
          y: hand.pinch.y,
          nx: hand.pinch.nx,
          ny: hand.pinch.ny,
          distance: hand.pinch.distance,
          strength: hand.pinch.strength,
          indexTip: hand.pinch.indexTip,
          thumbTip: hand.pinch.thumbTip,
          hand,
        });
      }

      if (hand.openPalm) {
        this.emit("open_palm", {
          handedness: hand.handedness,
          center: hand.center,
          hand,
        });
      }

      if (hand.fist) {
        this.emit("fist", {
          handedness: hand.handedness,
          center: hand.center,
          hand,
        });
      }

      if (hand.thumbsUp) {
        this.emit("thumbs_up", {
          handedness: hand.handedness,
          tip: hand.landmarks[4],
          center: hand.center,
          hand,
        });
      }

      if (hand.thumbsDown) {
        this.emit("thumbs_down", {
          handedness: hand.handedness,
          tip: hand.landmarks[4],
          center: hand.center,
          hand,
        });
      }

      if (hand.pinkyUp) {
        this.emit("pinky_up", {
          handedness: hand.handedness,
          tip: hand.landmarks[20],
          center: hand.center,
          hand,
        });
      }

      if (hand.rockOn.active) {
        this.emit("rock_on", {
          handedness: hand.handedness,
          indexTip: hand.rockOn.indexTip,
          pinkyTip: hand.rockOn.pinkyTip,
          center: hand.center,
          hand,
        });
      }

      if (hand.okSign.active) {
        this.emit("ok_sign", {
          handedness: hand.handedness,
          x: hand.okSign.x,
          y: hand.okSign.y,
          radius: hand.okSign.radius,
          center: hand.center,
          hand,
        });
      }

      if (hand.fingerGun.active) {
        this.emit("finger_gun", {
          handedness: hand.handedness,
          tip: hand.fingerGun.tip,
          dirX: hand.fingerGun.dirX,
          dirY: hand.fingerGun.dirY,
          hand,
        });
      }

      if (hand.twoFingers.active) {
        this.emit("two_fingers", {
          handedness: hand.handedness,
          x: hand.twoFingers.x,
          y: hand.twoFingers.y,
          tip: hand.twoFingers.tip,
          center: hand.center,
          hand,
        });
      }

      if (hand.pointing.active) {
        this.emit("pointing", {
          handedness: hand.handedness,
          x: hand.pointing.x,
          y: hand.pointing.y,
          nx: hand.pointing.nx,
          ny: hand.pointing.ny,
          tip: hand.pointing.tip,
          hand,
        });
      }

      this.emit("hand_velocity", {
        handedness: hand.handedness,
        vx: hand.velocity.vx,
        vy: hand.velocity.vy,
        speed: hand.velocity.speed,
        direction: hand.velocity.direction,
        hand,
      });
    }
  }

  drawSkeleton(hands) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.viewWidth, this.viewHeight);

    for (const hand of hands) {
      const palette = HAND_COLORS[hand.handedness] || HAND_COLORS.Right;
      const pts = hand.landmarks;
      const { x, y, width, height } = hand.bbox;

      // Bounding box
      ctx.save();
      ctx.strokeStyle = palette.box;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([8, 6]);
      this.roundRect(ctx, x, y, width, height, 14);
      ctx.stroke();
      ctx.setLineDash([]);

      // Hand label chip (Right / Left + gesture)
      const label =
        hand.primaryGesture !== "none"
          ? `${hand.handedness} • ${hand.primaryGesture}`
          : hand.handedness;
      ctx.font = '600 12px "JetBrains Mono", monospace';
      const textWidth = ctx.measureText(label).width;
      const chipW = textWidth + 16;
      const chipH = 22;
      const chipX = x;
      const chipY = Math.max(8, y - chipH - 6);

      ctx.fillStyle = "rgba(7, 12, 24, 0.82)";
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 1;
      this.roundRect(ctx, chipX, chipY, chipW, chipH, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f8fafc";
      ctx.textBaseline = "middle";
      ctx.fillText(label, chipX + 8, chipY + chipH / 2 + 0.5);

      // Skeleton bones
      ctx.strokeStyle = palette.primary;
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      ctx.shadowColor = palette.glow;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      for (const [start, end] of HAND_CONNECTIONS) {
        const a = pts[start];
        const b = pts[end];
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      // Landmarks (21 dots)
      ctx.shadowBlur = 6;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.beginPath();
        ctx.arc(p.x, p.y, isTip ? 5 : 3.2, 0, Math.PI * 2);
        ctx.fillStyle = isTip ? "#ffffff" : palette.primary;
        ctx.fill();
      }

      // Visual pinch line between thumb and index
      if (hand.pinch.active) {
        ctx.beginPath();
        ctx.moveTo(hand.pinch.thumbTip.x, hand.pinch.thumbTip.y);
        ctx.lineTo(hand.pinch.indexTip.x, hand.pinch.indexTip.y);
        ctx.strokeStyle = "#fde047";
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(hand.pinch.x, hand.pinch.y, 10, 0, Math.PI * 2);
        ctx.strokeStyle = "#fde047";
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }
}
