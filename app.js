const VIDEO_SRC = "Film_Strips_Wall_720_h264.mp4";
const MODEL_SRC = "SSJJ.glb";
const LOOP_WRAP_EPSILON = 0.2;
const ROOM_ON_DELAY_MS = 1000;
const ROOM_FADE_MS = 420;
const ROOM_SLOWDOWN_FACTOR = 0.8;

const ROOM_BACK_COUNT = 10;
const ROOM_FORWARD_COUNT = 8;
const ROOM_INDEXES = Array.from(
  { length: ROOM_BACK_COUNT + ROOM_FORWARD_COUNT + 1 },
  (_, i) => i - ROOM_BACK_COUNT
);
const ROOM_LENGTH = 9.52;
const ROOM_NEAR_DEPTH = 2.4;
const ROOM_HALF_HEIGHT = 1.45;
const ROOM_HALF_WIDTH = ROOM_HALF_HEIGHT * (16 / 9);
const ROOM_PATCH_SEGMENTS = 20;
const MODEL_WIDTH_FIT = 0.72;
const MODEL_HEIGHT_FIT = 0.85;
const MODEL_DEPTH_FIT = 0.58;
const MODEL_FLOOR_MARGIN = 0.01;
const MODEL_WALL_MARGIN = 0.04;

const DRIFT_BASE_SPEED = 0.08;
const DRIFT_MAX_SPEED = 0.32;
const DRIFT_RAMP_MS = 6500;

const TORCH_PROFILE = [
  {
    distanceScale: 0.95,
    minOpacity: 0.56,
    intensity: 0.34,
    falloffPower: 1.22,
  },
  {
    distanceScale: 0.7,
    minOpacity: 0.22,
    intensity: 0.72,
    falloffPower: 1.03,
  },
  {
    distanceScale: 0.45,
    minOpacity: 0.05,
    intensity: 0.96,
    falloffPower: 0.84,
  },
];

const MOTION_SMOOTHING = 0.14;
const TILT_RANGE = 35;
const DRIFT_RADIUS_RATIO = 0.14;
const DRIFT_SPEED_X = 0.00095;
const DRIFT_SPEED_Y = 0.00074;
const DRIFT_EASE = 0.1;
const TILT_FALLBACK_TIMEOUT_MS = 2200;

const PAN_MAX_YAW = Math.PI / 6;
const PAN_MAX_PITCH = Math.PI / 7.2;
const PAN_FOCUS_SCALE = 0.82;
const PAN_TURN_IN_MS = 2400;
const PAN_HOLD_MS = 3650;
const PAN_TURN_OUT_MS = 8000;
const PAN_PEEK_FORWARD = 1.05;
const PAN_PEEK_SIDE = 0.34;
const PAN_PEEK_VERTICAL = 0.12;

const CAMERA_FOV = 54;

const canvas = document.getElementById("roomCanvas");
const sourceVideo = document.getElementById("sourceVideo");
const startButton = document.getElementById("startButton");
const tiltButton = document.getElementById("tiltButton");

if (!window.THREE) {
  throw new Error("Three.js failed to load.");
}

const { THREE } = window;

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: "high-performance",
});
renderer.setClearColor(0x000000, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
const MAX_ANISOTROPY = Math.max(1, renderer.capabilities.getMaxAnisotropy());

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);

const modelAmbientLight = new THREE.AmbientLight(0xffffff, 0.95);
const modelKeyLight = new THREE.DirectionalLight(0xffffff, 0.85);
modelKeyLight.position.set(-1.2, 1.8, 1.4);
scene.add(modelAmbientLight);
scene.add(modelKeyLight);

const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.05, 220);
camera.position.set(0, 0, 0);
camera.rotation.order = "YXZ";

const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
const projectTemp = new THREE.Vector3();

const geometryState = {
  width: 0,
  height: 0,
  aspect: 1,
};

const pointerState = {
  x: 0,
  y: 0,
  active: false,
};

const inputState = {
  isMobile: false,
  mode: "pointer",
  orientationSupported: false,
  tiltRequested: false,
  requestingPermission: false,
  tiltEnabledAtMs: 0,
  lastTiltEventAtMs: 0,
  virtualX: 0,
  virtualY: 0,
  targetX: 0,
  targetY: 0,
  driftPhaseX: 0,
  driftPhaseY: 1.12,
};

const playbackState = {
  loopIndex: 0,
  lastMasterTime: 0,
  loopStartAtMs: performance.now(),
};

const driftState = {
  enabled: true,
  startedAtMs: performance.now(),
  speed: 0,
};

const cameraState = {
  driftZ: 0,
};

const panState = {
  active: false,
  startMs: 0,
  fromYaw: 0,
  fromPitch: 0,
  targetYaw: 0,
  targetPitch: 0,
  fromPeekX: 0,
  fromPeekY: 0,
  fromPeekZ: 0,
  targetPeekX: 0,
  targetPeekY: 0,
  targetPeekZ: 0,
};

let frameRequestId = null;
let lastFrameTimeMs = performance.now();

const clickableMeshes = [];
const modelState = {
  root: null,
  loaded: false,
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeInOutCubic(t) {
  if (t < 0.5) {
    return 4 * t * t * t;
  }
  return 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function configureVideo(video) {
  video.src = VIDEO_SRC;
  video.loop = true;
  video.muted = true;
  video.defaultMuted = true;
  video.preload = "auto";
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
}

function createVideoElement(existing) {
  if (existing) {
    configureVideo(existing);
    return existing;
  }

  const video = document.createElement("video");
  video.className = "source-video";
  configureVideo(video);
  document.body.appendChild(video);
  return video;
}

function createVideoTexture(video, rotationRad) {
  const texture = new THREE.VideoTexture(video);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = MAX_ANISOTROPY;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.center.set(0.5, 0.5);
  texture.rotation = rotationRad;
  return texture;
}

function createCanvasTexture(canvas, rotationRad) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = MAX_ANISOTROPY;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.center.set(0.5, 0.5);
  texture.rotation = rotationRad;
  return texture;
}

function createSoftSource(video, width, height, blurPx) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  return {
    video,
    canvas,
    ctx,
    width,
    height,
    blurPx,
    lastUpdateMs: 0,
  };
}

function isPowerOfTwo(value) {
  return value > 0 && (value & (value - 1)) === 0;
}

function configureTrackSampling(track) {
  const video = track.video;
  const sampleWidth = track.softSource ? track.softSource.width : video.videoWidth;
  const sampleHeight = track.softSource ? track.softSource.height : video.videoHeight;
  const canUseMipmaps =
    renderer.capabilities.isWebGL2 ||
    (isPowerOfTwo(sampleWidth) && isPowerOfTwo(sampleHeight));

  const minFilter = canUseMipmaps
    ? THREE.LinearMipmapLinearFilter
    : THREE.LinearFilter;

  Object.values(track.textures).forEach((texture) => {
    texture.minFilter = minFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = canUseMipmaps;
    texture.anisotropy = MAX_ANISOTROPY;
    texture.needsUpdate = true;
  });
}

function createTrack(depth, existingVideo = null) {
  const video = createVideoElement(existingVideo);
  const speed = Math.pow(ROOM_SLOWDOWN_FACTOR, depth);
  const softSource = depth >= 2 ? createSoftSource(video, 320, 180, 1.5) : null;
  const textureFactory = softSource
    ? (rotationRad) => createCanvasTexture(softSource.canvas, rotationRad)
    : (rotationRad) => createVideoTexture(video, rotationRad);

  return {
    depth,
    speed,
    video,
    softSource,
    textures: {
      top: textureFactory(Math.PI / 2),
      side: textureFactory(Math.PI),
      bottom: textureFactory(Math.PI / 2),
    },
  };
}

const tracks = [createTrack(0, sourceVideo), createTrack(1), createTrack(2)];

function fitModelInFirstRoom(root) {
  root.position.set(0, 0, 0);
  root.rotation.set(0, 0, 0);
  root.scale.setScalar(1);
  root.updateMatrixWorld(true);

  const initialBounds = new THREE.Box3().setFromObject(root);
  if (initialBounds.isEmpty()) {
    return;
  }

  const size = new THREE.Vector3();
  initialBounds.getSize(size);
  if (size.x < size.z) {
    root.rotation.y = Math.PI / 2;
    root.updateMatrixWorld(true);
  }

  const bounds = new THREE.Box3().setFromObject(root);
  bounds.getSize(size);

  const maxWidth = ROOM_HALF_WIDTH * 2 * MODEL_WIDTH_FIT;
  const maxHeight = ROOM_HALF_HEIGHT * 2 * MODEL_HEIGHT_FIT;
  const maxDepth = ROOM_LENGTH * MODEL_DEPTH_FIT;
  const scale = Math.min(
    maxWidth / Math.max(size.x, 0.001),
    maxHeight / Math.max(size.y, 0.001),
    maxDepth / Math.max(size.z, 0.001)
  );
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);

  const placedBounds = new THREE.Box3().setFromObject(root);
  const floorY = -ROOM_HALF_HEIGHT + MODEL_FLOOR_MARGIN;
  const backWallZ = -(ROOM_NEAR_DEPTH + ROOM_LENGTH) + MODEL_WALL_MARGIN;
  const centerX = (placedBounds.min.x + placedBounds.max.x) * 0.5;

  root.position.x += -centerX;
  root.position.y += floorY - placedBounds.min.y;
  root.position.z += backWallZ - placedBounds.min.z;
  root.updateMatrixWorld(true);
}

function loadModelAsset() {
  if (!THREE.GLTFLoader) {
    console.warn("GLTFLoader is unavailable; SSJJ.glb was not loaded.");
    return;
  }

  const loader = new THREE.GLTFLoader();
  loader.load(
    MODEL_SRC,
    (gltf) => {
      const root = gltf.scene || gltf.scenes?.[0];
      if (!root) {
        return;
      }

      root.traverse((node) => {
        if (!node.isMesh) {
          return;
        }

        const mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach((mat) => {
          if (!mat || !mat.map) {
            return;
          }
          mat.map.anisotropy = MAX_ANISOTROPY;
          mat.map.needsUpdate = true;
        });
      });

      scene.add(root);
      modelState.root = root;
      modelState.loaded = true;
      fitModelInFirstRoom(root);
    },
    undefined,
    (error) => {
      console.warn("Failed to load SSJJ.glb", error);
    }
  );
}

function trackForRoomIndex(roomIndex) {
  if (roomIndex <= 0) {
    return tracks[0];
  }

  if (roomIndex === 1) {
    return tracks[1];
  }

  return tracks[2];
}

function createRoom(roomIndex) {
  const track = trackForRoomIndex(roomIndex);
  const group = new THREE.Group();
  scene.add(group);

  return {
    index: roomIndex,
    trackDepth: track.depth,
    group,
    surfaces: [],
  };
}

const rooms = ROOM_INDEXES.map((index) => createRoom(index));

function disposeRoomGeometry(room) {
  room.surfaces.forEach((surface) => {
    room.group.remove(surface.mesh);
    surface.mesh.geometry.dispose();
    surface.mesh.material.dispose();
  });

  room.surfaces = [];
}

function bilerp(corners, u, v) {
  const w00 = (1 - u) * (1 - v);
  const w10 = u * (1 - v);
  const w11 = u * v;
  const w01 = (1 - u) * v;

  return new THREE.Vector3(
    corners.tl.x * w00 + corners.tr.x * w10 + corners.br.x * w11 + corners.bl.x * w01,
    corners.tl.y * w00 + corners.tr.y * w10 + corners.br.y * w11 + corners.bl.y * w01,
    corners.tl.z * w00 + corners.tr.z * w10 + corners.br.z * w11 + corners.bl.z * w01
  );
}

function patchGeometry(corners, segmentsU, segmentsV) {
  const vertCount = (segmentsU + 1) * (segmentsV + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  let vPtr = 0;
  let uvPtr = 0;

  for (let y = 0; y <= segmentsV; y += 1) {
    const v = y / segmentsV;
    for (let x = 0; x <= segmentsU; x += 1) {
      const u = x / segmentsU;
      const p = bilerp(corners, u, v);

      positions[vPtr] = p.x;
      positions[vPtr + 1] = p.y;
      positions[vPtr + 2] = p.z;
      vPtr += 3;

      uvs[uvPtr] = u;
      uvs[uvPtr + 1] = v;
      uvPtr += 2;
    }
  }

  for (let y = 0; y < segmentsV; y += 1) {
    for (let x = 0; x < segmentsU; x += 1) {
      const a = y * (segmentsU + 1) + x;
      const b = a + 1;
      const c = a + (segmentsU + 1);
      const d = c + 1;

      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  return geometry;
}

function averageCorners(corners) {
  const center = new THREE.Vector3();
  center.add(corners.tl);
  center.add(corners.tr);
  center.add(corners.br);
  center.add(corners.bl);
  center.multiplyScalar(0.25);
  return center;
}

function addRoomSurface(room, key, corners, texture) {
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 1,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const geometry = patchGeometry(corners, ROOM_PATCH_SEGMENTS, ROOM_PATCH_SEGMENTS);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.surfaceKey = key;
  mesh.userData.roomIndex = room.index;

  room.group.add(mesh);
  room.surfaces.push({
    key,
    mesh,
    center: averageCorners(corners),
  });
  clickableMeshes.push(mesh);
}

function computeRoomSpec(index) {
  const nearDepth = ROOM_NEAR_DEPTH + index * ROOM_LENGTH;
  const farDepth = nearDepth + ROOM_LENGTH;

  const nearHalfW = ROOM_HALF_WIDTH;
  const nearHalfH = ROOM_HALF_HEIGHT;
  const farHalfW = ROOM_HALF_WIDTH;
  const farHalfH = ROOM_HALF_HEIGHT;

  const zNear = -nearDepth;
  const zFar = -farDepth;

  return {
    ntl: new THREE.Vector3(-nearHalfW, nearHalfH, zNear),
    ntr: new THREE.Vector3(nearHalfW, nearHalfH, zNear),
    nbl: new THREE.Vector3(-nearHalfW, -nearHalfH, zNear),
    nbr: new THREE.Vector3(nearHalfW, -nearHalfH, zNear),
    ftl: new THREE.Vector3(-farHalfW, farHalfH, zFar),
    ftr: new THREE.Vector3(farHalfW, farHalfH, zFar),
    fbl: new THREE.Vector3(-farHalfW, -farHalfH, zFar),
    fbr: new THREE.Vector3(farHalfW, -farHalfH, zFar),
  };
}

function rebuildRoomGeometry() {
  clickableMeshes.length = 0;

  rooms.forEach((room) => {
    disposeRoomGeometry(room);
    const track = trackForRoomIndex(room.index);
    const spec = computeRoomSpec(room.index);

    addRoomSurface(
      room,
      "top",
      { tl: spec.ntl, tr: spec.ntr, br: spec.ftr, bl: spec.ftl },
      track.textures.top
    );
    addRoomSurface(
      room,
      "left",
      { tl: spec.ntl, tr: spec.ftl, br: spec.fbl, bl: spec.nbl },
      track.textures.side
    );
    addRoomSurface(
      room,
      "right",
      { tl: spec.ftr, tr: spec.ntr, br: spec.nbr, bl: spec.fbr },
      track.textures.side
    );
    addRoomSurface(
      room,
      "bottom",
      { tl: spec.fbl, tr: spec.fbr, br: spec.nbr, bl: spec.nbl },
      track.textures.bottom
    );
  });
}

function initializeVirtualPointer() {
  const x = geometryState.width * 0.5;
  const y = geometryState.height * 0.5;
  inputState.virtualX = x;
  inputState.virtualY = y;
  inputState.targetX = x;
  inputState.targetY = y;
}

function resizeRenderer() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const dpr = clamp(window.devicePixelRatio || 1, 1, 2.5);

  geometryState.width = width;
  geometryState.height = height;
  geometryState.aspect = width / Math.max(1, height);

  renderer.setPixelRatio(dpr);
  renderer.setSize(width, height, false);

  camera.aspect = geometryState.aspect;
  camera.updateProjectionMatrix();

  if (inputState.virtualX === 0 && inputState.virtualY === 0) {
    initializeVirtualPointer();
  }

  rebuildRoomGeometry();
  if (modelState.loaded && modelState.root) {
    fitModelInFirstRoom(modelState.root);
  }
}

function setInputMode(mode) {
  inputState.mode = mode;
  if (mode === "tilt") {
    inputState.tiltEnabledAtMs = performance.now();
    inputState.lastTiltEventAtMs = 0;
  }
}

function isMobileDevice() {
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const mobileUA = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  return coarse || mobileUA;
}

function handlePointerMove(event) {
  if (inputState.isMobile) {
    return;
  }
  pointerState.active = true;
  pointerState.x = event.clientX;
  pointerState.y = event.clientY;
}

function clearPointerState() {
  if (inputState.isMobile) {
    return;
  }
  pointerState.active = false;
}

function mapTiltToTarget(beta, gamma) {
  const b = clamp(beta, -TILT_RANGE, TILT_RANGE);
  const g = clamp(gamma, -TILT_RANGE, TILT_RANGE);

  const nx = (g + TILT_RANGE) / (2 * TILT_RANGE);
  const ny = (b + TILT_RANGE) / (2 * TILT_RANGE);

  inputState.targetX = nx * geometryState.width;
  inputState.targetY = ny * geometryState.height;
}

function handleDeviceOrientation(event) {
  if (inputState.mode !== "tilt") {
    return;
  }
  if (typeof event.beta !== "number" || typeof event.gamma !== "number") {
    return;
  }

  inputState.lastTiltEventAtMs = performance.now();
  mapTiltToTarget(event.beta, event.gamma);
}

async function enableTiltFromGesture() {
  if (!inputState.isMobile || !inputState.orientationSupported) {
    return false;
  }

  const EventClass = window.DeviceOrientationEvent;
  if (!EventClass) {
    setInputMode("drift");
    tiltButton.hidden = true;
    return false;
  }

  if (typeof EventClass.requestPermission === "function") {
    if (inputState.requestingPermission) {
      return false;
    }

    inputState.requestingPermission = true;
    try {
      const result = await EventClass.requestPermission();
      if (result === "granted") {
        setInputMode("tilt");
        tiltButton.hidden = true;
        return true;
      }
      setInputMode("drift");
      tiltButton.hidden = false;
      return false;
    } catch {
      setInputMode("drift");
      tiltButton.hidden = false;
      return false;
    } finally {
      inputState.requestingPermission = false;
      inputState.tiltRequested = true;
    }
  }

  setInputMode("tilt");
  tiltButton.hidden = true;
  inputState.tiltRequested = true;
  return true;
}

function updateDriftPointer(deltaMs) {
  const radius = Math.min(geometryState.width, geometryState.height) * DRIFT_RADIUS_RATIO;
  const dt = clamp(deltaMs, 0, 50);

  inputState.driftPhaseX += dt * DRIFT_SPEED_X;
  inputState.driftPhaseY += dt * DRIFT_SPEED_Y;

  inputState.targetX = geometryState.width * 0.5 + Math.cos(inputState.driftPhaseX) * radius;
  inputState.targetY =
    geometryState.height * 0.5 + Math.sin(inputState.driftPhaseY) * radius * 0.72;

  inputState.virtualX = lerp(inputState.virtualX, inputState.targetX, DRIFT_EASE);
  inputState.virtualY = lerp(inputState.virtualY, inputState.targetY, DRIFT_EASE);
}

function updateTiltPointer() {
  inputState.virtualX = lerp(inputState.virtualX, inputState.targetX, MOTION_SMOOTHING);
  inputState.virtualY = lerp(inputState.virtualY, inputState.targetY, MOTION_SMOOTHING);
}

function updateMobileInput(nowMs, deltaMs) {
  if (!inputState.isMobile) {
    return;
  }

  if (inputState.mode === "tilt") {
    if (
      inputState.lastTiltEventAtMs === 0 &&
      nowMs - inputState.tiltEnabledAtMs > TILT_FALLBACK_TIMEOUT_MS
    ) {
      setInputMode("drift");
      tiltButton.hidden = false;
      return;
    }

    updateTiltPointer();
    return;
  }

  updateDriftPointer(deltaMs);
}

function ensurePlaybackRate(track) {
  if (track.video.playbackRate !== track.speed) {
    track.video.playbackRate = track.speed;
  }
}

async function playVideo(video) {
  try {
    await video.play();
    return true;
  } catch {
    return false;
  }
}

async function playTrack(track) {
  ensurePlaybackRate(track);
  if (!track.video.paused) {
    return true;
  }
  return playVideo(track.video);
}

function pauseTrack(track) {
  if (!track.video.paused) {
    track.video.pause();
  }
}

function innerRoomActivation(roomIndex, nowMs) {
  if (roomIndex <= 0) {
    return roomIndex === 0 ? 1 : 0;
  }

  if (roomIndex > 2) {
    return 0;
  }

  if (playbackState.loopIndex < roomIndex) {
    return 0;
  }
  if (playbackState.loopIndex > roomIndex) {
    return 1;
  }

  const delayMs = roomIndex * ROOM_ON_DELAY_MS;
  const elapsedMs = nowMs - playbackState.loopStartAtMs;
  return clamp((elapsedMs - delayMs) / ROOM_FADE_MS, 0, 1);
}

function roomActivation(roomIndex, nowMs) {
  if (roomIndex < 0) {
    return 1;
  }

  if (roomIndex <= 2) {
    return innerRoomActivation(roomIndex, nowMs);
  }

  if (playbackState.loopIndex < 2) {
    return 0;
  }
  if (playbackState.loopIndex > 2) {
    return 1;
  }

  const elapsedMs = nowMs - playbackState.loopStartAtMs;
  const extraDelayMs = (roomIndex - 2) * (ROOM_ON_DELAY_MS * 0.45);
  return clamp((elapsedMs - extraDelayMs) / ROOM_FADE_MS, 0, 1);
}

function shouldTrackRun(trackDepth, nowMs) {
  if (trackDepth === 0) {
    return true;
  }

  return innerRoomActivation(trackDepth, nowMs) > 0;
}

function onMasterLoopWrapped(nowMs) {
  playbackState.loopIndex += 1;
  playbackState.loopStartAtMs = nowMs;

  tracks.forEach((track) => {
    if (track.depth > 0 && playbackState.loopIndex === track.depth) {
      pauseTrack(track);
      track.video.currentTime = 0;
    }
  });
}

function updateLoopState(nowMs) {
  const masterVideo = tracks[0].video;
  if (masterVideo.readyState < 2) {
    return;
  }

  const currentTime = masterVideo.currentTime;
  if (
    playbackState.lastMasterTime > LOOP_WRAP_EPSILON &&
    currentTime + LOOP_WRAP_EPSILON < playbackState.lastMasterTime
  ) {
    onMasterLoopWrapped(nowMs);
  }

  playbackState.lastMasterTime = currentTime;
}

function syncTrackPlayback(nowMs) {
  tracks.forEach((track) => {
    if (shouldTrackRun(track.depth, nowMs)) {
      void playTrack(track);
    } else {
      pauseTrack(track);
      if (track.video.currentTime !== 0) {
        track.video.currentTime = 0;
      }
    }
  });
}

function updateSoftTrackTextures(nowMs) {
  tracks.forEach((track) => {
    if (!track.softSource) {
      return;
    }

    const source = track.softSource;
    if (source.video.readyState < 2) {
      return;
    }
    if (nowMs - source.lastUpdateMs < 33) {
      return;
    }

    const { ctx, video, width, height, blurPx } = source;
    ctx.save();
    if ("filter" in ctx) {
      ctx.filter = `blur(${blurPx}px)`;
    }
    ctx.drawImage(video, 0, 0, width, height);
    ctx.restore();
    source.lastUpdateMs = nowMs;

    Object.values(track.textures).forEach((texture) => {
      texture.needsUpdate = true;
    });
  });
}

function updateDrift(nowMs, deltaMs) {
  if (!driftState.enabled) {
    return;
  }

  const rampT = clamp((nowMs - driftState.startedAtMs) / DRIFT_RAMP_MS, 0, 1);
  const ramp = easeInOutCubic(rampT);
  const targetSpeed = clamp(DRIFT_BASE_SPEED * ramp, 0, DRIFT_MAX_SPEED);
  const speedBlend = 1 - Math.exp(-deltaMs * 0.0065);
  driftState.speed = lerp(driftState.speed, targetSpeed, speedBlend);
  cameraState.driftZ += (deltaMs / 1000) * driftState.speed;
}

function startPanFromHit(hit) {
  if (!hit || !hit.point) {
    return;
  }

  const baseZ = cameraState.driftZ;
  const target = hit.point.clone().sub(camera.position);
  const horizontal = Math.hypot(target.x, target.z);
  const uv = hit.uv || { x: 0.5, y: 0.5 };
  const radial = clamp(Math.hypot(uv.x - 0.5, uv.y - 0.5) / 0.7071, 0, 1);
  const edgeGain = lerp(0.72, 1.28, radial);

  const targetYaw = clamp(
    Math.atan2(-target.x, -target.z) * PAN_FOCUS_SCALE * edgeGain,
    -PAN_MAX_YAW,
    PAN_MAX_YAW
  );
  const targetPitch = clamp(
    Math.atan2(target.y, Math.max(0.0001, horizontal)) *
      PAN_FOCUS_SCALE *
      lerp(0.8, 1.2, radial),
    -PAN_MAX_PITCH,
    PAN_MAX_PITCH
  );

  if (Math.abs(targetYaw) < 0.001 && Math.abs(targetPitch) < 0.001) {
    return;
  }

  panState.active = true;
  panState.startMs = performance.now();
  panState.fromYaw = camera.rotation.y;
  panState.fromPitch = camera.rotation.x;
  panState.targetYaw = targetYaw;
  panState.targetPitch = targetPitch;

  panState.fromPeekX = camera.position.x;
  panState.fromPeekY = camera.position.y;
  panState.fromPeekZ = camera.position.z - baseZ;

  const yawUnit = clamp(targetYaw / PAN_MAX_YAW, -1, 1);
  const pitchUnit = clamp(targetPitch / PAN_MAX_PITCH, -1, 1);
  panState.targetPeekX = yawUnit * PAN_PEEK_SIDE;
  panState.targetPeekY = -pitchUnit * PAN_PEEK_VERTICAL;
  panState.targetPeekZ = -PAN_PEEK_FORWARD;
}

function updatePan(nowMs) {
  const baseZ = cameraState.driftZ;

  if (!panState.active) {
    camera.rotation.x = 0;
    camera.rotation.y = 0;
    camera.position.x = 0;
    camera.position.y = 0;
    camera.position.z = baseZ;
    return;
  }

  const elapsed = nowMs - panState.startMs;
  const total = PAN_TURN_IN_MS + PAN_HOLD_MS + PAN_TURN_OUT_MS;

  if (elapsed >= total) {
    panState.active = false;
    camera.rotation.x = 0;
    camera.rotation.y = 0;
    camera.position.x = 0;
    camera.position.y = 0;
    camera.position.z = baseZ;
    return;
  }

  if (elapsed < PAN_TURN_IN_MS) {
    const t = easeInOutCubic(clamp(elapsed / PAN_TURN_IN_MS, 0, 1));
    camera.rotation.y = lerp(panState.fromYaw, panState.targetYaw, t);
    camera.rotation.x = lerp(panState.fromPitch, panState.targetPitch, t);
    camera.position.x = lerp(panState.fromPeekX, panState.targetPeekX, t);
    camera.position.y = lerp(panState.fromPeekY, panState.targetPeekY, t);
    camera.position.z = baseZ + lerp(panState.fromPeekZ, panState.targetPeekZ, t);
  } else if (elapsed < PAN_TURN_IN_MS + PAN_HOLD_MS) {
    camera.rotation.y = panState.targetYaw;
    camera.rotation.x = panState.targetPitch;
    camera.position.x = panState.targetPeekX;
    camera.position.y = panState.targetPeekY;
    camera.position.z = baseZ + panState.targetPeekZ;
  } else {
    const outElapsed = elapsed - PAN_TURN_IN_MS - PAN_HOLD_MS;
    const t = easeInOutCubic(clamp(outElapsed / PAN_TURN_OUT_MS, 0, 1));
    camera.rotation.y = lerp(panState.targetYaw, 0, t);
    camera.rotation.x = lerp(panState.targetPitch, 0, t);
    camera.position.x = lerp(panState.targetPeekX, 0, t);
    camera.position.y = lerp(panState.targetPeekY, 0, t);
    camera.position.z = baseZ + lerp(panState.targetPeekZ, 0, t);
  }
}

function activePointer() {
  if (inputState.isMobile) {
    if (inputState.mode === "tilt" || inputState.mode === "drift") {
      return {
        x: inputState.virtualX,
        y: inputState.virtualY,
      };
    }
    return {
      x: geometryState.width * 0.5,
      y: geometryState.height * 0.5,
    };
  }

  if (pointerState.active) {
    return { x: pointerState.x, y: pointerState.y };
  }

  return null;
}

function projectToScreen(point) {
  projectTemp.copy(point);
  projectTemp.project(camera);
  return {
    x: (projectTemp.x * 0.5 + 0.5) * geometryState.width,
    y: (-projectTemp.y * 0.5 + 0.5) * geometryState.height,
  };
}

function torchProfileForRoom(roomIndex) {
  if (roomIndex >= 2) {
    return TORCH_PROFILE[2];
  }
  if (roomIndex >= 1) {
    return TORCH_PROFILE[1];
  }
  return TORCH_PROFILE[0];
}

function roomCenterZ(roomIndex) {
  const centerDepth = ROOM_NEAR_DEPTH + roomIndex * ROOM_LENGTH + ROOM_LENGTH * 0.5;
  return -centerDepth;
}

function roomDistanceFromCamera(roomIndex) {
  return Math.abs(roomCenterZ(roomIndex) - camera.position.z);
}

function roomBaseBrightness(roomIndex) {
  const distance = roomDistanceFromCamera(roomIndex);
  const falloff = Math.exp(-distance / (ROOM_LENGTH * 1.55));
  return clamp(falloff * 1.15, 0.03, 1);
}

function roomSoftness(roomIndex) {
  const distance = roomDistanceFromCamera(roomIndex);
  return clamp((distance - ROOM_LENGTH * 1.2) / (ROOM_LENGTH * 5.5), 0, 0.95);
}

function surfaceTorchOpacity(surface, roomIndex, pointer) {
  if (!pointer) {
    return 1;
  }

  const profile = torchProfileForRoom(roomIndex);
  const center2d = projectToScreen(surface.center);
  const distance = Math.hypot(pointer.x - center2d.x, pointer.y - center2d.y);
  const maxDistance =
    Math.hypot(geometryState.width, geometryState.height) * profile.distanceScale;
  const normalized = clamp(distance / Math.max(1, maxDistance), 0, 1);
  const opacity = 1 - profile.intensity * Math.pow(normalized, profile.falloffPower);
  return clamp(opacity, profile.minOpacity, 1);
}

function applyRoomOpacity(nowMs) {
  const pointer = activePointer();

  rooms.forEach((room) => {
    const activation = roomActivation(room.index, nowMs);
    const brightness = roomBaseBrightness(room.index);
    const roomAlpha = activation * brightness;

    room.surfaces.forEach((surface) => {
      const torch = surfaceTorchOpacity(surface, room.index, pointer);
      const soft = roomSoftness(room.index);
      const alpha = roomAlpha * torch * (1 - soft * 0.18);
      surface.mesh.material.opacity = alpha;
      surface.mesh.material.color.setScalar(1 - soft * 0.22);
      surface.mesh.visible = alpha > 0.001;
    });
  });
}

function handleCanvasClick(event) {
  if (clickableMeshes.length === 0) {
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  pointerNdc.set(x, y);
  raycaster.setFromCamera(pointerNdc, camera);
  const hits = raycaster.intersectObjects(clickableMeshes, false);
  if (hits.length === 0) {
    return;
  }

  startPanFromHit(hits[0]);
}

function render(nowMs) {
  const deltaMs = nowMs - lastFrameTimeMs;
  lastFrameTimeMs = nowMs;

  updateLoopState(nowMs);
  syncTrackPlayback(nowMs);
  updateSoftTrackTextures(nowMs);
  updateMobileInput(nowMs, deltaMs);
  updateDrift(nowMs, deltaMs);
  updatePan(nowMs);
  camera.updateMatrixWorld();
  applyRoomOpacity(nowMs);

  renderer.render(scene, camera);
  frameRequestId = window.requestAnimationFrame(render);
}

function startRenderLoop() {
  if (frameRequestId !== null) {
    return;
  }
  lastFrameTimeMs = performance.now();
  frameRequestId = window.requestAnimationFrame(render);
}

function stopRenderLoop() {
  if (frameRequestId === null) {
    return;
  }
  window.cancelAnimationFrame(frameRequestId);
  frameRequestId = null;
}

function showStartButton() {
  startButton.hidden = false;
}

function hideStartButton() {
  startButton.hidden = true;
}

async function startPlayback() {
  const master = tracks[0];
  const started = await playTrack(master);
  if (!started) {
    showStartButton();
    return false;
  }

  hideStartButton();
  playbackState.lastMasterTime = master.video.currentTime || 0;
  playbackState.loopStartAtMs = performance.now() - playbackState.lastMasterTime * 1000;

  syncTrackPlayback(performance.now());
  startRenderLoop();
  return true;
}

function wireVideoEvents() {
  tracks.forEach((track) => {
    track.video.addEventListener("loadeddata", () => {
      ensurePlaybackRate(track);
      configureTrackSampling(track);
    });
  });
}

function wireEvents() {
  window.addEventListener("resize", resizeRenderer);
  window.addEventListener("pointermove", handlePointerMove);
  window.addEventListener("pointerleave", clearPointerState);
  window.addEventListener("blur", clearPointerState);

  if (inputState.orientationSupported) {
    window.addEventListener("deviceorientation", handleDeviceOrientation, true);
  }

  canvas.addEventListener("click", handleCanvasClick);

  tiltButton.addEventListener("click", () => {
    void enableTiltFromGesture();
  });

  startButton.addEventListener("click", () => {
    if (inputState.isMobile) {
      void enableTiltFromGesture();
    }
    void startPlayback();
  });

  document.addEventListener(
    "touchstart",
    () => {
      if (inputState.isMobile && !inputState.tiltRequested) {
        void enableTiltFromGesture();
      }
    },
    { passive: true }
  );

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopRenderLoop();
      return;
    }
    void startPlayback();
  });

  wireVideoEvents();
}

function initInputMode() {
  inputState.isMobile = isMobileDevice();
  inputState.orientationSupported = typeof window.DeviceOrientationEvent !== "undefined";

  if (inputState.isMobile) {
    setInputMode("drift");
    tiltButton.hidden = !inputState.orientationSupported;
  } else {
    setInputMode("pointer");
    tiltButton.hidden = true;
  }
}

function init() {
  initInputMode();

  tracks.forEach((track) => {
    ensurePlaybackRate(track);
    configureTrackSampling(track);
  });

  loadModelAsset();
  resizeRenderer();
  wireEvents();
  void startPlayback();
}

init();
