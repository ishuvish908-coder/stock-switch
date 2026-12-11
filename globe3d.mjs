import * as THREE from "./vendor/three.module.min.js";

const GLOBE_RADIUS = 1.65;

function latLonToVec3(lat, lon, radius = GLOBE_RADIUS) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  return new THREE.Vector3(
    -(radius * Math.sin(phi) * Math.cos(theta)),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

function buildNodesCatalog() {
  return [
    // Live PS-03 Indore Operational Nodes (offset slightly on globe so each is distinct & clickable)
    { id: "depot", name: "Indore Central Warehouse", kind: "Warehouse", lat: 22.7, lon: 75.8, source: "LIVE APP DATA", detail: "Primary depot · 12u opening stock" },
    { id: "rau", name: "Rau Retail Shop", kind: "Retail Shop", lat: 20.6, lon: 73.2, source: "LIVE APP DATA", detail: "Pickups PU-214, PU-216, PU-218" },
    { id: "vijay", name: "Vijay Nagar Shop", kind: "Retail Shop", lat: 24.4, lon: 78.4, source: "LIVE APP DATA", detail: "Pickups PU-215, PU-217, PU-219" },
    { id: "central", name: "Central Cable Supply", kind: "Factory / Primary Supplier", lat: 26.5, lon: 76.8, source: "LIVE APP DATA", detail: "PO-461 (24u), PO-462 (12u)" },
    { id: "palasia", name: "Palasia Electrical Wholesale", kind: "Backup Supplier", lat: 21.3, lon: 79.1, source: "LIVE APP DATA", detail: "Backup Quote Q-22 · Cap 24u" },
    // Extended Global Logistics Corridors (Clearly labeled DEMO SIMULATION)
    { id: "mumbai", name: "Nhava Sheva Port (Mumbai)", kind: "Sea Port", lat: 18.95, lon: 72.95, source: "DEMO SIMULATION", detail: "West Coast Import Gateway" },
    { id: "dubai", name: "Jebel Ali Port (Dubai)", kind: "Sea Port", lat: 24.99, lon: 55.06, source: "DEMO SIMULATION", detail: "Middle East Transshipment Hub" },
    { id: "singapore", name: "Singapore Maritime Hub", kind: "Sea Port", lat: 1.35, lon: 103.82, source: "DEMO SIMULATION", detail: "APAC Container Consolidation" },
    { id: "shenzhen", name: "Shenzhen Electronics Factory", kind: "Factory", lat: 22.54, lon: 114.06, source: "DEMO SIMULATION", detail: "Component Manufacturing Origin" },
    { id: "rotterdam", name: "Rotterdam Europort", kind: "Sea Port", lat: 51.92, lon: 4.48, source: "DEMO SIMULATION", detail: "European Distribution Terminal" },
  ];
}

const ROUTES_SPEC = [
  { from: "shenzhen", to: "singapore", kind: "demo" },
  { from: "singapore", to: "mumbai", kind: "demo" },
  { from: "rotterdam", to: "dubai", kind: "demo" },
  { from: "dubai", to: "mumbai", kind: "demo" },
  { from: "mumbai", to: "depot", kind: "demo" },
  { from: "central", to: "rau", kind: "primary" },
  { from: "central", to: "vijay", kind: "primary" },
  { from: "depot", to: "rau", kind: "recovery" },
  { from: "depot", to: "vijay", kind: "recovery" },
  { from: "palasia", to: "rau", kind: "recovery" },
  { from: "palasia", to: "vijay", kind: "recovery" },
];

export function initGlobalSupplyGlobe({ onNodeSelect } = {}) {
  const canvas = document.getElementById("globe-webgl-canvas");
  if (!canvas) return { active: false, updateData: () => {} };

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
    });
  } catch {
    return { active: false, updateData: () => {} };
  }

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 0.35, 5.2);

  // Ambient & directional lighting
  scene.add(new THREE.AmbientLight(0x929ead, 0.9));
  const cyanLight = new THREE.DirectionalLight(0x16d9d2, 1.3);
  cyanLight.position.set(5, 3, 4);
  scene.add(cyanLight);
  const coralLight = new THREE.DirectionalLight(0xff6b78, 0.75);
  coralLight.position.set(-5, -2, 3);
  scene.add(coralLight);

  const globeGroup = new THREE.Group();
  // Orient India (~76E, 22N) toward the viewer on initial load
  globeGroup.rotation.y = -2.85;
  globeGroup.rotation.x = 0.28;
  scene.add(globeGroup);

  // 1. Core Midnight Globe Sphere
  const sphereGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 48, 48);
  const sphereMat = new THREE.MeshPhongMaterial({
    color: 0x0d1522,
    emissive: 0x080b12,
    specular: 0x171d36,
    shininess: 18,
    transparent: true,
    opacity: 0.92,
  });
  globeGroup.add(new THREE.Mesh(sphereGeo, sphereMat));

  // 2. Subtle Latitude/Longitude Digital Network Grid
  const wireGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.004, 24, 18);
  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x16d9d2,
    wireframe: true,
    transparent: true,
    opacity: 0.08,
  });
  globeGroup.add(new THREE.Mesh(wireGeo, wireMat));

  // 3. Atmospheric Fresnel-like Rim Glow
  const atmoGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.09, 40, 40);
  const atmoMat = new THREE.MeshBasicMaterial({
    color: 0x16d9d2,
    transparent: true,
    opacity: 0.06,
    side: THREE.BackSide,
  });
  globeGroup.add(new THREE.Mesh(atmoGeo, atmoMat));

  // 4. Global Network Lattice + Stylized Continental Landmass Points
  // Approximate bounding boxes for major landmasses so the sphere reads clearly as Earth
  const LAND_BOXES = [
    [8, 35, 68, 92],   // India & South Asia
    [20, 55, 75, 135], // East & Central Asia
    [35, 70, -10, 40], // Europe
    [-35, 35, -17, 50],// Africa
    [15, 70, -165, -55],// North America
    [-55, 12, -80, -35],// South America
    [-42, -12, 113, 154],// Australia
  ];
  const isLand = (lat, lon) => LAND_BOXES.some(([la1, la2, lo1, lo2]) => lat >= la1 && lat <= la2 && lon >= lo1 && lon <= lo2);

  const latticeCount = 1200;
  const landPositions = [];
  const oceanPositions = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < latticeCount; i++) {
    const y = 1 - (i / (latticeCount - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const theta = goldenAngle * i;
    const x = Math.cos(theta) * r;
    const z = Math.sin(theta) * r;
    const lat = 90 - Math.acos(y) * (180 / Math.PI);
    const lon = ((Math.atan2(z, -x) * (180 / Math.PI)) - 180 + 540) % 360 - 180;
    const p = new THREE.Vector3(x, y, z).multiplyScalar(GLOBE_RADIUS * 1.008);
    if (isLand(lat, lon)) landPositions.push(p.x, p.y, p.z);
    else oceanPositions.push(p.x, p.y, p.z);
  }
  const landGeo = new THREE.BufferGeometry();
  landGeo.setAttribute("position", new THREE.Float32BufferAttribute(landPositions, 3));
  const landMat = new THREE.PointsMaterial({ color: 0x16d9d2, size: 0.026, transparent: true, opacity: 0.62 });
  globeGroup.add(new THREE.Points(landGeo, landMat));

  const oceanGeo = new THREE.BufferGeometry();
  oceanGeo.setAttribute("position", new THREE.Float32BufferAttribute(oceanPositions, 3));
  const oceanMat = new THREE.PointsMaterial({ color: 0x4788c7, size: 0.012, transparent: true, opacity: 0.20 });
  globeGroup.add(new THREE.Points(oceanGeo, oceanMat));

  // 5. Interactive Nodes (Ports, Factories, Warehouses, Shops)
  const nodesData = buildNodesCatalog();
  const nodeMap = {};
  const clickableMeshes = [];
  const nodeGeo = new THREE.SphereGeometry(0.036, 16, 16);
  const ringGeo = new THREE.RingGeometry(0.052, 0.072, 24);

  for (const nd of nodesData) {
    const pos = latLonToVec3(nd.lat, nd.lon, GLOBE_RADIUS * 1.018);
    const mat = new THREE.MeshBasicMaterial({ color: 0x16d9d2 });
    const mesh = new THREE.Mesh(nodeGeo, mat);
    mesh.position.copy(pos);
    mesh.userData = { node: nd };

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x16d9d2,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.55,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.copy(pos);
    ring.lookAt(pos.clone().multiplyScalar(2));

    globeGroup.add(mesh, ring);
    clickableMeshes.push(mesh);
    nodeMap[nd.id] = { ...nd, pos, mesh, mat, ring, ringMat, status: "healthy" };
  }

  // 6. Animated Shipping Routes & Moving Shipment Indicators
  const routeVisuals = [];
  const shipGeo = new THREE.SphereGeometry(0.022, 10, 10);

  for (const r of ROUTES_SPEC) {
    const a = nodeMap[r.from];
    const b = nodeMap[r.to];
    if (!a || !b) continue;

    const mid = a.pos.clone().add(b.pos).multiplyScalar(0.5);
    const dist = a.pos.distanceTo(b.pos);
    mid.normalize().multiplyScalar(GLOBE_RADIUS + Math.min(0.55, 0.14 + dist * 0.25));

    const curve = new THREE.QuadraticBezierCurve3(a.pos, mid, b.pos);
    const points = curve.getPoints(40);
    const lineGeo = new THREE.BufferGeometry().setFromPoints(points);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x16d9d2,
      transparent: true,
      opacity: r.kind === "demo" ? 0.28 : 0.65,
    });
    const line = new THREE.Line(lineGeo, lineMat);
    globeGroup.add(line);

    const shipMat = new THREE.MeshBasicMaterial({ color: 0xf4f7fa });
    const ship = new THREE.Mesh(shipGeo, shipMat);
    globeGroup.add(ship);

    routeVisuals.push({
      ...r,
      curve,
      line,
      lineMat,
      ship,
      shipMat,
      progress: Math.random(),
      speed: r.kind === "demo" ? 0.0022 : 0.0038,
    });
  }

  // Mouse-controlled rotation, zoom & raycasting
  let autoRotate = !reducedMotion;
  let isDragging = false;
  let prevX = 0;
  let prevY = 0;
  let dragMoved = false;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  function setInteractiveMode(enabled) {
    canvas.style.pointerEvents = enabled ? "auto" : "none";
  }

  canvas.addEventListener("pointerdown", e => {
    isDragging = true;
    dragMoved = false;
    prevX = e.clientX;
    prevY = e.clientY;
  });

  window.addEventListener("pointermove", e => {
    if (!isDragging) return;
    const dx = e.clientX - prevX;
    const dy = e.clientY - prevY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) dragMoved = true;
    globeGroup.rotation.y += dx * 0.0055;
    globeGroup.rotation.x = Math.max(-1.1, Math.min(1.1, globeGroup.rotation.x + dy * 0.0045));
    prevX = e.clientX;
    prevY = e.clientY;
  });

  window.addEventListener("pointerup", e => {
    if (isDragging && !dragMoved) {
      pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, false);
      if (hits.length > 0 && onNodeSelect) {
        onNodeSelect(nodeMap[hits[0].object.userData.node.id]);
      }
    }
    isDragging = false;
  });

  canvas.addEventListener(
    "wheel",
    e => {
      e.preventDefault();
      camera.position.z = Math.max(2.9, Math.min(7.5, camera.position.z + e.deltaY * 0.003));
    },
    { passive: false },
  );

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  function updateData(ctx) {
    const kpis = ctx?.bundle?.kpis;
    if (!kpis) return;
    const disrupted = Boolean(kpis.disruption?.active);
    const atRisk = kpis.atRiskPickups > 0;

    // Update live PS-03 nodes
    const setNodeState = (id, isAlert, detailText) => {
      const n = nodeMap[id];
      if (!n) return;
      n.status = isAlert ? "disrupted" : "healthy";
      n.detail = detailText;
      const col = isAlert ? 0xff6b78 : 0x16d9d2;
      n.mat.color.setHex(col);
      n.ringMat.color.setHex(col);
    };

    setNodeState("central", disrupted, disrupted ? `DISRUPTED: ${kpis.disruption.days}-day dispatch pause` : "Scheduled deliveries active");
    setNodeState("rau", atRisk && kpis.board.some(o => o.location === "rau" && o.atRisk), `Rau Shop · ${kpis.board.filter(o => o.location === "rau" && o.atRisk).length} pickup(s) at risk`);
    setNodeState("vijay", atRisk && kpis.board.some(o => o.location === "vijay" && o.atRisk), `Vijay Nagar · ${kpis.board.filter(o => o.location === "vijay" && o.atRisk).length} pickup(s) at risk`);
    setNodeState("depot", false, `Indore Warehouse · ${kpis.warehouseStock}u available (${kpis.warehouseDispatched}u dispatched)`);
    setNodeState("palasia", false, "Palasia Electrical Wholesale · Backup Ready (24u)");

    for (const rv of routeVisuals) {
      if (rv.kind === "primary") {
        rv.lineMat.color.setHex(disrupted ? 0xff6b78 : 0x16d9d2);
        rv.shipMat.color.setHex(disrupted ? 0xff6b78 : 0xf4f7fa);
      } else if (rv.kind === "recovery") {
        rv.lineMat.color.setHex(0x16d9d2);
        rv.lineMat.opacity = disrupted ? 0.85 : 0.35;
      }
    }
  }

  let pulsePhase = 0;
  function animate() {
    requestAnimationFrame(animate);
    if (document.hidden) return;

    if (autoRotate && !isDragging) {
      globeGroup.rotation.y += 0.0014;
    }

    pulsePhase += 0.04;
    const pulseScale = 1 + Math.sin(pulsePhase) * 0.22;
    for (const n of Object.values(nodeMap)) {
      if (n.status === "disrupted") {
        n.ring.scale.setScalar(pulseScale);
        n.ringMat.opacity = 0.45 + Math.sin(pulsePhase) * 0.35;
      } else {
        n.ring.scale.setScalar(1);
        n.ringMat.opacity = 0.45;
      }
    }

    for (const rv of routeVisuals) {
      rv.progress = (rv.progress + rv.speed) % 1;
      rv.ship.position.copy(rv.curve.getPointAt(rv.progress));
    }

    renderer.render(scene, camera);
  }
  animate();

  function setTheme(theme) {
    const isLight = theme === "light";
    if (isLight) {
      sphereMat.color.setHex(0xdbeafe);
      sphereMat.emissive.setHex(0xbfdbfe);
      sphereMat.specular.setHex(0xffffff);
      sphereMat.opacity = 0.65;
      wireMat.color.setHex(0x0e9f99);
      wireMat.opacity = 0.14;
      atmoMat.color.setHex(0x38bdf8);
      atmoMat.opacity = 0.10;
      landMat.color.setHex(0x0284c7);
      landMat.opacity = 0.72;
      oceanMat.color.setHex(0x64748b);
      oceanMat.opacity = 0.16;
    } else {
      sphereMat.color.setHex(0x0d1522);
      sphereMat.emissive.setHex(0x080b12);
      sphereMat.specular.setHex(0x171d36);
      sphereMat.opacity = 0.92;
      wireMat.color.setHex(0x16d9d2);
      wireMat.opacity = 0.08;
      atmoMat.color.setHex(0x16d9d2);
      atmoMat.opacity = 0.06;
      landMat.color.setHex(0x16d9d2);
      landMat.opacity = 0.62;
      oceanMat.color.setHex(0x4788c7);
      oceanMat.opacity = 0.20;
    }
  }
  setTheme(document.documentElement.dataset.theme || "dark");

  return {
    active: true,
    setTheme,
    updateData,
    setInteractiveMode,
    toggleAutoRotate: () => {
      autoRotate = !autoRotate;
      return autoRotate;
    },
    zoomIn: () => {
      camera.position.z = Math.max(2.9, camera.position.z - 0.45);
    },
    zoomOut: () => {
      camera.position.z = Math.min(7.5, camera.position.z + 0.45);
    },
  };
}
