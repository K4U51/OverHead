import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Eye, EyeOff, Globe2, LocateFixed, Navigation, Compass, ZoomIn, ZoomOut } from 'lucide-react';
import type {
  AircraftState,
  CameraPreset,
  FlightVisualizationData,
  ObserverLocation,
  OrbitPoint,
  SatelliteState,
} from '../types/sky';
import { createEarthTextures } from '../utils/earthTexture';
import { altKmToGlobeRadius, getSunDirectionVec3, latLonRadiusToVec3 } from '../utils/skyMath';
import { pickClosestTargetOnScreen, type PickCandidate } from '../utils/skyPicking';

interface GlobeViewportProps {
  observer: ObserverLocation;
  satellites: SatelliteState[];
  aircraft: AircraftState[];
  selectedId: string | null;
  selectedTrack: OrbitPoint[];
  selectedFlightViz: FlightVisualizationData | null;
  cameraPreset: CameraPreset;
  cameraRequestNonce: number;
  onSelectTarget: (id: string | null) => void;
  onCameraPresetChange: (preset: CameraPreset) => void;
}

const GLOBE_RADIUS = 1;
const MAX_SAT_INSTANCES = 280;
const MAX_ADSB_INSTANCES = 220;

// Pre-allocated reusable math helpers outside render loops (Zero GC)
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _vecC = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();
const _east = new THREE.Vector3();
const _north = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();

function disposeObject3DTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else {
        mesh.material.dispose();
      }
    }
  });
}

function createAircraftGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.0095);
  shape.lineTo(0.0019, 0.0028);
  shape.lineTo(0.0085, -0.002);
  shape.lineTo(0.0085, -0.004);
  shape.lineTo(0.0019, -0.0018);
  shape.lineTo(0.0015, -0.0064);
  shape.lineTo(0.0042, -0.0086);
  shape.lineTo(0.0042, -0.0096);
  shape.lineTo(0, -0.0082);
  shape.lineTo(-0.0042, -0.0096);
  shape.lineTo(-0.0042, -0.0086);
  shape.lineTo(-0.0015, -0.0064);
  shape.lineTo(-0.0019, -0.0018);
  shape.lineTo(-0.0085, -0.004);
  shape.lineTo(-0.0085, -0.002);
  shape.lineTo(-0.0019, 0.0028);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.0014,
    bevelEnabled: false,
  });
  geo.center();
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function createHeroSatelliteGroup(): THREE.Group {
  const group = new THREE.Group();

  const busGeo = new THREE.BoxGeometry(0.02, 0.02, 0.026);
  const busMat = new THREE.MeshStandardMaterial({
    color: 0xeab308,
    metalness: 0.85,
    roughness: 0.28,
  });
  const bus = new THREE.Mesh(busGeo, busMat);
  group.add(bus);

  const panelGeo = new THREE.BoxGeometry(0.068, 0.0025, 0.02);
  const panelMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    emissive: 0x0369a1,
    emissiveIntensity: 0.35,
    metalness: 0.55,
    roughness: 0.2,
  });
  const leftWing = new THREE.Mesh(panelGeo, panelMat);
  leftWing.position.x = -0.052;
  const rightWing = new THREE.Mesh(panelGeo, panelMat);
  rightWing.position.x = 0.052;
  group.add(leftWing, rightWing);

  const trussGeo = new THREE.CylinderGeometry(0.0018, 0.0018, 0.14, 8);
  trussGeo.rotateZ(Math.PI / 2);
  const trussMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    metalness: 0.9,
    roughness: 0.2,
  });
  const truss = new THREE.Mesh(trussGeo, trussMat);
  group.add(truss);

  const dishGeo = new THREE.ConeGeometry(0.011, 0.008, 12);
  const dishMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    metalness: 0.35,
    roughness: 0.45,
  });
  const dish = new THREE.Mesh(dishGeo, dishMat);
  dish.position.y = -0.015;
  group.add(dish);

  return group;
}

function createHeroAircraftGroup(): THREE.Group {
  const group = new THREE.Group();

  const fuseGeo = new THREE.CylinderGeometry(0.0022, 0.0018, 0.024, 12);
  fuseGeo.rotateX(Math.PI / 2);
  const fuseMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    metalness: 0.55,
    roughness: 0.25,
  });
  const fuse = new THREE.Mesh(fuseGeo, fuseMat);
  group.add(fuse);

  const noseGeo = new THREE.ConeGeometry(0.0022, 0.0055, 12);
  noseGeo.rotateX(Math.PI / 2);
  const nose = new THREE.Mesh(noseGeo, fuseMat);
  nose.position.z = 0.0145;
  group.add(nose);

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.006);
  wingShape.lineTo(0.014, -0.0055);
  wingShape.lineTo(0.014, -0.0082);
  wingShape.lineTo(0, -0.0015);
  wingShape.lineTo(-0.014, -0.0082);
  wingShape.lineTo(-0.014, -0.0055);
  wingShape.closePath();

  const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.0009, bevelEnabled: false });
  wingGeo.rotateX(-Math.PI / 2);
  const wingMat = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xd97706,
    emissiveIntensity: 0.35,
    metalness: 0.5,
    roughness: 0.3,
  });
  const wings = new THREE.Mesh(wingGeo, wingMat);
  group.add(wings);

  const finGeo = new THREE.BoxGeometry(0.0008, 0.0055, 0.0045);
  const fin = new THREE.Mesh(finGeo, wingMat);
  fin.position.set(0, 0.003, -0.0095);
  group.add(fin);

  const beaconGeo = new THREE.SphereGeometry(0.0016, 8, 8);
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const beacon = new THREE.Mesh(beaconGeo, beaconMat);
  beacon.position.set(0, 0.0062, -0.0095);
  group.add(beacon);

  return group;
}

function createObserverBeaconGroup(): THREE.Group {
  const group = new THREE.Group();

  const ringGeo = new THREE.RingGeometry(0.016, 0.024, 32);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.y = 0.003;
  group.add(ring);

  const spireGeo = new THREE.CylinderGeometry(0.0022, 0.0045, 0.036, 12);
  const spireMat = new THREE.MeshStandardMaterial({
    color: 0x34d399,
    emissive: 0x059669,
    emissiveIntensity: 0.55,
    metalness: 0.5,
    roughness: 0.25,
  });
  const spire = new THREE.Mesh(spireGeo, spireMat);
  spire.position.y = 0.018;
  group.add(spire);

  const tipGeo = new THREE.OctahedronGeometry(0.009, 0);
  const tipMat = new THREE.MeshStandardMaterial({
    color: 0xa7f3d0,
    emissive: 0x10b981,
    emissiveIntensity: 0.8,
    metalness: 0.2,
    roughness: 0.15,
  });
  const tip = new THREE.Mesh(tipGeo, tipMat);
  tip.position.y = 0.044;
  group.add(tip);

  const localAirspaceGeo = new THREE.RingGeometry(0.052, 0.056, 48);
  localAirspaceGeo.rotateX(-Math.PI / 2);
  const localAirspaceMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const localAirspaceRing = new THREE.Mesh(localAirspaceGeo, localAirspaceMat);
  localAirspaceRing.position.y = 0.005;
  group.add(localAirspaceRing);

  const rayPts = [new THREE.Vector3(0, 0.028, 0), new THREE.Vector3(0, 0.34, 0)];
  const rayGeo = new THREE.BufferGeometry().setFromPoints(rayPts);
  const rayMat = new THREE.LineBasicMaterial({
    color: 0x34d399,
    transparent: true,
    opacity: 0.48,
  });
  const zenithRay = new THREE.Line(rayGeo, rayMat);
  group.add(zenithRay);

  const arcRadius = 0.22;
  const arcMat = new THREE.LineBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.24,
  });
  const nsPts: THREE.Vector3[] = [];
  const ewPts: THREE.Vector3[] = [];
  const ringPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI;
    nsPts.push(new THREE.Vector3(0, Math.sin(a) * arcRadius, Math.cos(a) * arcRadius));
    ewPts.push(new THREE.Vector3(Math.cos(a) * arcRadius, Math.sin(a) * arcRadius, 0));
    const c = (i / 48) * Math.PI * 2;
    ringPts.push(new THREE.Vector3(Math.cos(c) * arcRadius, 0.003, Math.sin(c) * arcRadius));
  }
  group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(nsPts), arcMat));
  group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ewPts), arcMat));
  group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ringPts), arcMat));

  return group;
}

export function GlobeViewport({
  observer,
  satellites,
  aircraft,
  selectedId,
  selectedTrack,
  selectedFlightViz,
  cameraPreset,
  cameraRequestNonce,
  onSelectTarget,
  onCameraPresetChange,
}: GlobeViewportProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [hoveredChip, setHoveredChip] = useState<{
    id: string;
    label: string;
    sub: string;
    kind: 'satellite' | 'aircraft';
    x: number;
    y: number;
    canvasW: number;
    canvasH: number;
  } | null>(null);

  const observerRef = useRef(observer);
  const satellitesRef = useRef(satellites);
  const aircraftRef = useRef(aircraft);
  const selectedIdRef = useRef(selectedId);
  const selectedTrackRef = useRef(selectedTrack);
  const selectedFlightVizRef = useRef(selectedFlightViz);
  const onSelectTargetRef = useRef(onSelectTarget);

  observerRef.current = observer;
  satellitesRef.current = satellites;
  aircraftRef.current = aircraft;
  selectedIdRef.current = selectedId;
  selectedTrackRef.current = selectedTrack;
  selectedFlightVizRef.current = selectedFlightViz;
  onSelectTargetRef.current = onSelectTarget;

  const cameraGoalRef = useRef<{
    active: boolean;
    camPos: THREE.Vector3;
    targetPos: THREE.Vector3;
  }>({
    active: false,
    camPos: new THREE.Vector3(0, 0, 3.2),
    targetPos: new THREE.Vector3(0, 0, 0),
  });

  const zoomFactorRef = useRef<number>(1);

  useEffect(() => {
    const obs = observerRef.current;
    const [ox, oy, oz] = latLonRadiusToVec3(obs.lat, obs.lon, GLOBE_RADIUS);
    const obsNorm = new THREE.Vector3(ox, oy, oz).normalize();

    const worldUp = new THREE.Vector3(0, 1, 0);
    const tangentEast = new THREE.Vector3().crossVectors(worldUp, obsNorm);
    if (tangentEast.lengthSq() < 1e-4) tangentEast.set(1, 0, 0);
    tangentEast.normalize();
    const tangentSouth = new THREE.Vector3().crossVectors(obsNorm, tangentEast).normalize();

    if (cameraPreset === 'global') {
      cameraGoalRef.current.camPos.copy(obsNorm).multiplyScalar(2.95);
      cameraGoalRef.current.targetPos.set(0, 0, 0);
      cameraGoalRef.current.active = true;
      return;
    }

    if (cameraPreset === 'zenith') {
      cameraGoalRef.current.camPos.copy(obsNorm).multiplyScalar(1.62);
      cameraGoalRef.current.targetPos.copy(obsNorm).multiplyScalar(0.98);
      cameraGoalRef.current.active = true;
      return;
    }

    if (cameraPreset === 'target' && selectedIdRef.current) {
      const sat = satellitesRef.current.find((s) => s.id === selectedIdRef.current);
      if (sat) {
        const r = altKmToGlobeRadius(sat.altKm, 'satellite', GLOBE_RADIUS);
        const [tx, ty, tz] = latLonRadiusToVec3(sat.lat, sat.lon, r);
        const tgtVec = new THREE.Vector3(tx, ty, tz);
        const tgtDir = tgtVec.clone().normalize();
        cameraGoalRef.current.camPos.copy(tgtDir).multiplyScalar(r + 0.72);
        cameraGoalRef.current.targetPos.copy(tgtVec).multiplyScalar(0.55);
        cameraGoalRef.current.active = true;
        return;
      }
      const ac = aircraftRef.current.find((a) => a.id === selectedIdRef.current);
      if (ac) {
        const r = altKmToGlobeRadius(ac.altKm, 'aircraft', GLOBE_RADIUS);
        const [tx, ty, tz] = latLonRadiusToVec3(ac.lat, ac.lon, r);
        const tgtVec = new THREE.Vector3(tx, ty, tz);
        const tgtDir = tgtVec.clone().normalize();
        const acEast = new THREE.Vector3().crossVectors(worldUp, tgtDir);
        if (acEast.lengthSq() < 1e-4) acEast.set(1, 0, 0);
        acEast.normalize();
        const acSouth = new THREE.Vector3().crossVectors(tgtDir, acEast).normalize();

        cameraGoalRef.current.camPos
          .copy(tgtDir)
          .multiplyScalar(r + 0.21)
          .addScaledVector(acSouth, 0.09)
          .addScaledVector(acEast, 0.035);
        cameraGoalRef.current.targetPos.copy(tgtVec);
        cameraGoalRef.current.active = true;
        return;
      }
    }

    const camPos = obsNorm
      .clone()
      .multiplyScalar(1.25)
      .addScaledVector(tangentSouth, 0.28)
      .addScaledVector(tangentEast, 0.09);

    cameraGoalRef.current.camPos.copy(camPos);
    cameraGoalRef.current.targetPos.copy(obsNorm).multiplyScalar(0.99);
    cameraGoalRef.current.active = true;
  }, [cameraPreset, cameraRequestNonce]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = false;

    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    container.appendChild(canvas);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => {
      setContextLost(false);
    };
    canvas.addEventListener('webglcontextlost', handleContextLost);
    canvas.addEventListener('webglcontextrestored', handleContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07090e);
    scene.fog = new THREE.FogExp2(0x07090e, 0.015);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.008, 120);
    const initObs = observerRef.current;
    const [iox, ioy, ioz] = latLonRadiusToVec3(initObs.lat, initObs.lon, GLOBE_RADIUS);
    const initNorm = new THREE.Vector3(iox, ioy, ioz).normalize();
    const initUp = new THREE.Vector3(0, 1, 0);
    const initEast = new THREE.Vector3().crossVectors(initUp, initNorm);
    if (initEast.lengthSq() < 1e-4) initEast.set(1, 0, 0);
    initEast.normalize();
    const initSouth = new THREE.Vector3().crossVectors(initNorm, initEast).normalize();
    camera.position
      .copy(initNorm)
      .multiplyScalar(1.25)
      .addScaledVector(initSouth, 0.28)
      .addScaledVector(initEast, 0.09);

    const controls = new OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 0.04;
    controls.maxDistance = 5.4;
    controls.rotateSpeed = 0.65;
    controls.zoomSpeed = 0.9;
    controls.target.copy(initNorm).multiplyScalar(0.99);
    controls.update();

    controls.addEventListener('start', () => {
      cameraGoalRef.current.active = false;
    });

    const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.85);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfffbeb, 2.1);
    const [sx, sy, sz] = getSunDirectionVec3(new Date());
    sunLight.position.set(sx * 12, sy * 12, sz * 12);
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
    rimLight.position.set(-sx * 8, -sy * 4 + 3, -sz * 8);
    scene.add(rimLight);

    const starCount = 1200;
    const starPos = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const r = 38 + Math.random() * 24;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const tint = 0.72 + Math.random() * 0.28;
      starColors[i * 3] = tint * (0.9 + Math.random() * 0.1);
      starColors[i * 3 + 1] = tint;
      starColors[i * 3 + 2] = Math.min(1, tint + 0.12);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
    const starMat = new THREE.PointsMaterial({
      size: 0.14,
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      sizeAttenuation: true,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const { map: earthMap, roughnessMap: earthRough } = createEarthTextures(maxAniso);
    const earthGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 64, 48);
    const earthMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: earthMap,
      roughnessMap: earthRough,
      roughness: 0.92,
      metalness: 0.04,
      envMapIntensity: 0.14,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    scene.add(earthMesh);

    const atmosGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.048, 48, 36);
    const atmosMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          float intensity = pow(0.68 - dot(vNormal, -vViewDir), 3.4);
          gl_FragColor = vec4(0.08, 0.62, 0.92, 0.55) * clamp(intensity, 0.0, 1.0);
        }
      `,
    });
    const atmosMesh = new THREE.Mesh(atmosGeo, atmosMat);
    scene.add(atmosMesh);

    const observerGroup = createObserverBeaconGroup();
    scene.add(observerGroup);

    const heroSatGroup = createHeroSatelliteGroup();
    heroSatGroup.visible = false;
    scene.add(heroSatGroup);

    const heroAcGroup = createHeroAircraftGroup();
    heroAcGroup.visible = false;
    scene.add(heroAcGroup);

    const satGeo = new THREE.OctahedronGeometry(0.015, 0);
    const satMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.4,
    });
    const satInstanced = new THREE.InstancedMesh(satGeo, satMat, MAX_SAT_INSTANCES);
    satInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    satInstanced.frustumCulled = false;
    satInstanced.count = 0;
    scene.add(satInstanced);

    const adsbGeo = createAircraftGeometry();
    const adsbMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xd97706,
      emissiveIntensity: 0.45,
      roughness: 0.3,
      metalness: 0.55,
    });
    const adsbInstanced = new THREE.InstancedMesh(adsbGeo, adsbMat, MAX_ADSB_INSTANCES);
    adsbInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    adsbInstanced.frustumCulled = false;
    adsbInstanced.count = 0;
    scene.add(adsbInstanced);

    const trackGeo = new THREE.BufferGeometry();
    const trackMat = new THREE.LineBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.85,
    });
    const trackLine = new THREE.Line(trackGeo, trackMat);
    trackLine.frustumCulled = false;
    scene.add(trackLine);

    const flightTraveledGeo = new THREE.BufferGeometry();
    const flightTraveledMat = new THREE.LineBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.95,
    });
    const flightTraveledLine = new THREE.Line(flightTraveledGeo, flightTraveledMat);
    flightTraveledLine.frustumCulled = false;
    flightTraveledLine.visible = false;
    scene.add(flightTraveledLine);

    const flightRemainGeo = new THREE.BufferGeometry();
    const flightRemainMat = new THREE.LineDashedMaterial({
      color: 0x94a3b8,
      dashSize: 0.02,
      gapSize: 0.012,
      transparent: true,
      opacity: 0.65,
    });
    const flightRemainLine = new THREE.Line(flightRemainGeo, flightRemainMat);
    flightRemainLine.frustumCulled = false;
    flightRemainLine.visible = false;
    scene.add(flightRemainLine);

    const airportPinGeo = new THREE.RingGeometry(0.0035, 0.006, 24);
    airportPinGeo.rotateX(-Math.PI / 2);
    const originPinMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const originPinMesh = new THREE.Mesh(airportPinGeo, originPinMat);
    originPinMesh.visible = false;
    scene.add(originPinMesh);

    const destPinMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const destPinMesh = new THREE.Mesh(airportPinGeo, destPinMat);
    destPinMesh.visible = false;
    scene.add(destPinMesh);

    const sightPts = new Float32Array(6);
    const sightGeo = new THREE.BufferGeometry();
    sightGeo.setAttribute('position', new THREE.BufferAttribute(sightPts, 3));
    const sightMat = new THREE.LineBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.78,
    });
    const sightLine = new THREE.Line(sightGeo, sightMat);
    sightLine.frustumCulled = false;
    sightLine.visible = false;
    scene.add(sightLine);

    const stemPts = new Float32Array(6);
    const stemGeo = new THREE.BufferGeometry();
    stemGeo.setAttribute('position', new THREE.BufferAttribute(stemPts, 3));
    const stemMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.45,
    });
    const stemLine = new THREE.Line(stemGeo, stemMat);
    stemLine.frustumCulled = false;
    stemLine.visible = false;
    scene.add(stemLine);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const pickItems: Array<{
      id: string;
      kind: 'satellite' | 'aircraft';
      label: string;
      sub: string;
      xyz: [number, number, number];
    }> = [];
    let downX = 0;
    let downY = 0;
    let downPointerId: number | null = null;
    let pointerDownTime = 0;

    const findTargetAtClientPos = (clientX: number, clientY: number, maxRadiusPx: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;

      camera.updateMatrixWorld();
      const camPos: [number, number, number] = [camera.position.x, camera.position.y, camera.position.z];
      const candidates: PickCandidate[] = [];

      for (let i = 0; i < pickItems.length; i++) {
        const item = pickItems[i];
        _vecA.set(item.xyz[0], item.xyz[1], item.xyz[2]).project(camera);
        const sx = (_vecA.x * 0.5 + 0.5) * rect.width;
        const sy = (-_vecA.y * 0.5 + 0.5) * rect.height;
        candidates.push({
          id: item.id,
          kind: item.kind,
          worldPos: item.xyz,
          screenX: sx,
          screenY: sy,
          ndcZ: _vecA.z,
        });
      }

      const hit = pickClosestTargetOnScreen(localX, localY, camPos, candidates, maxRadiusPx, GLOBE_RADIUS * 0.992);
      if (!hit) return null;
      const meta = pickItems.find((p) => p.id === hit.id);
      return meta ? { meta, x: hit.screenX, y: hit.screenY, canvasW: rect.width, canvasH: rect.height } : null;
    };

    const onPointerDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
      downPointerId = ev.pointerId;
      pointerDownTime = performance.now();
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch') return;
      if (ev.buttons !== 0) {
        canvas.style.cursor = 'grabbing';
        setHoveredChip(null);
        return;
      }
      const found = findTargetAtClientPos(ev.clientX, ev.clientY, 18);
      if (found) {
        canvas.style.cursor = 'pointer';
        setHoveredChip({
          id: found.meta.id,
          label: found.meta.label,
          sub: found.meta.sub,
          kind: found.meta.kind,
          x: found.x,
          y: found.y,
          canvasW: found.canvasW,
          canvasH: found.canvasH,
        });
      } else {
        canvas.style.cursor = 'grab';
        setHoveredChip((prev) => (prev ? null : prev));
      }
    };

    const onPointerLeave = () => {
      canvas.style.cursor = 'grab';
      setHoveredChip(null);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (downPointerId !== null && ev.pointerId !== downPointerId) return;
      downPointerId = null;

      const dx = ev.clientX - downX;
      const dy = ev.clientY - downY;
      const elapsed = performance.now() - pointerDownTime;
      if (dx * dx + dy * dy > 196 || elapsed > 600) return;

      const hitRadius = ev.pointerType === 'touch' ? 32 : 24;
      const found = findTargetAtClientPos(ev.clientX, ev.clientY, hitRadius);
      if (found) {
        setHoveredChip(null);
        onSelectTargetRef.current(found.meta.id);
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerup', onPointerUp);

    const handleResize = () => {
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    let frameId = 0;
    let disposed = false;
    let prevTime = performance.now();
    let lastTrackRef: OrbitPoint[] | null = null;
    let lastFlightVizRef: FlightVisualizationData | null = null;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function updateSceneObjects(dt: number) {
      const obs = observerRef.current;
      const sats = satellitesRef.current;
      const acs = aircraftRef.current;
      const selId = selectedIdRef.current;
      const track = selectedTrackRef.current;
      const flightViz = selectedFlightVizRef.current;

      const [sunX, sunY, sunZ] = getSunDirectionVec3(new Date());
      sunLight.position.set(sunX * 12, sunY * 12, sunZ * 12);

      const [ox, oy, oz] = latLonRadiusToVec3(obs.lat, obs.lon, GLOBE_RADIUS);
      observerGroup.position.set(ox, oy, oz);
      _normal.set(ox, oy, oz).normalize();
      _quat.setFromUnitVectors(_up, _normal);
      observerGroup.quaternion.copy(_quat);
      const obsSurfaceDist = Math.max(0.03, camera.position.length() - GLOBE_RADIUS);
      const obsBeaconScale = THREE.MathUtils.clamp(0.2 + obsSurfaceDist * 1.4, 0.22, 1.0);
      observerGroup.scale.setScalar(obsBeaconScale);

      if (zoomFactorRef.current !== 1) {
        const factor = THREE.MathUtils.clamp(zoomFactorRef.current, 0.25, 4);
        zoomFactorRef.current = 1;

        const baseTarget = cameraGoalRef.current.active
          ? cameraGoalRef.current.targetPos
          : controls.target;
        const baseCam = cameraGoalRef.current.active
          ? cameraGoalRef.current.camPos
          : camera.position;

        if (factor < 1 && baseTarget.lengthSq() < 0.05) {
          cameraGoalRef.current.targetPos.copy(_normal).multiplyScalar(0.99);
        } else {
          cameraGoalRef.current.targetPos.copy(baseTarget);
        }

        _vecA.subVectors(baseCam, cameraGoalRef.current.targetPos);
        const curDist = _vecA.length();
        const nextDist = THREE.MathUtils.clamp(curDist * factor, controls.minDistance, controls.maxDistance);
        _vecA.normalize().multiplyScalar(nextDist);
        cameraGoalRef.current.camPos.copy(cameraGoalRef.current.targetPos).add(_vecA);

        if (cameraGoalRef.current.camPos.length() < GLOBE_RADIUS + 0.032) {
          cameraGoalRef.current.camPos.setLength(GLOBE_RADIUS + 0.032);
        }
        cameraGoalRef.current.active = true;
      }

      if (cameraGoalRef.current.active) {
        const lambda = 6.2;
        const alpha = 1 - Math.exp(-lambda * Math.min(dt, 0.1));
        camera.position.lerp(cameraGoalRef.current.camPos, alpha);
        controls.target.lerp(cameraGoalRef.current.targetPos, alpha);
        if (
          camera.position.distanceTo(cameraGoalRef.current.camPos) < 0.004 &&
          controls.target.distanceTo(cameraGoalRef.current.targetPos) < 0.004
        ) {
          camera.position.copy(cameraGoalRef.current.camPos);
          controls.target.copy(cameraGoalRef.current.targetPos);
          cameraGoalRef.current.active = false;
        }
      }

      controls.update();

      const minSurfaceClearance = GLOBE_RADIUS + 0.03;
      if (camera.position.length() < minSurfaceClearance) {
        camera.position.setLength(minSurfaceClearance);
      }

      const satCount = Math.min(sats.length, MAX_SAT_INSTANCES);
      satInstanced.count = satCount;
      pickItems.length = 0;

      let selectedTargetVec: THREE.Vector3 | null = null;
      let selectedGroundVec: THREE.Vector3 | null = null;
      let selectedSatFound = false;

      for (let i = 0; i < satCount; i++) {
        const s = sats[i];
        const r = altKmToGlobeRadius(s.altKm, 'satellite', GLOBE_RADIUS);
        const [px, py, pz] = latLonRadiusToVec3(s.lat, s.lon, r);
        _vecA.set(px, py, pz);
        pickItems.push({
          id: s.id,
          kind: 'satellite',
          label: s.name,
          sub: `${s.category} · ${Math.round(s.altKm)} km · ${s.elevationDeg.toFixed(0)}° El`,
          xyz: [px, py, pz],
        });
        _normal.copy(_vecA).normalize();
        _quat.setFromUnitVectors(_up, _normal);

        const isSel = s.id === selId;
        const sc = isSel ? 0.001 : s.isOverhead ? 1.15 : 0.72;
        _scale.set(sc, sc, sc);
        _mat4.compose(_vecA, _quat, _scale);
        satInstanced.setMatrixAt(i, _mat4);

        if (isSel) {
          _color.setHex(0xe0f2fe);
          selectedSatFound = true;
          heroSatGroup.visible = true;
          heroSatGroup.position.copy(_vecA);
          heroSatGroup.quaternion.copy(_quat);
          selectedTargetVec = _vecB.copy(_vecA);
          const [gx, gy, gz] = latLonRadiusToVec3(s.lat, s.lon, GLOBE_RADIUS);
          selectedGroundVec = _vecC.set(gx, gy, gz);
        } else if (s.isOverhead) {
          _color.setHex(0x06b6d4);
        } else {
          _color.setHex(0x334e6f);
        }
        satInstanced.setColorAt(i, _color);
      }

      if (!selectedSatFound) {
        heroSatGroup.visible = false;
      }

      satInstanced.instanceMatrix.needsUpdate = true;
      if (satInstanced.instanceColor) satInstanced.instanceColor.needsUpdate = true;

      const acCount = Math.min(acs.length, MAX_ADSB_INSTANCES);
      adsbInstanced.count = acCount;
      let selectedAcFound = false;

      const camSurfaceDist = Math.max(0.03, camera.position.length() - GLOBE_RADIUS);
      const zoomAcScale = THREE.MathUtils.clamp(0.06 + camSurfaceDist * 0.85, 0.11, 1.0);
      const pinScale = THREE.MathUtils.clamp(0.25 + camSurfaceDist * 0.85, 0.28, 1.1);
      originPinMesh.scale.setScalar(pinScale);
      destPinMesh.scale.setScalar(pinScale);

      for (let i = 0; i < acCount; i++) {
        const ac = acs[i];
        const r = altKmToGlobeRadius(ac.altKm, 'aircraft', GLOBE_RADIUS);
        const [px, py, pz] = latLonRadiusToVec3(ac.lat, ac.lon, r);
        _vecA.set(px, py, pz);
        pickItems.push({
          id: ac.id,
          kind: 'aircraft',
          label: ac.callsign,
          sub: `${ac.aircraftType || 'Aircraft'} · ${Math.round(ac.altFt).toLocaleString()} ft · ${ac.elevationDeg.toFixed(0)}° El`,
          xyz: [px, py, pz],
        });
        _normal.copy(_vecA).normalize();

        _east.crossVectors(_up, _normal);
        if (_east.lengthSq() < 1e-6) _east.set(1, 0, 0);
        _east.normalize();
        _north.crossVectors(_normal, _east).normalize();

        const hdgRad = (ac.trackDeg * Math.PI) / 180;
        _forward
          .copy(_north)
          .multiplyScalar(Math.cos(hdgRad))
          .addScaledVector(_east, Math.sin(hdgRad))
          .normalize();
        _right.crossVectors(_normal, _forward).normalize();

        _mat4.makeBasis(_right.negate(), _normal, _forward);
        _quat.setFromRotationMatrix(_mat4);

        const isSel = ac.id === selId;
        const sc = isSel ? 0.001 : (ac.isOverhead ? 1.05 : 0.8) * zoomAcScale;
        _scale.set(sc, sc, sc);
        _mat4.compose(_vecA, _quat, _scale);
        adsbInstanced.setMatrixAt(i, _mat4);

        if (isSel) {
          _color.set
