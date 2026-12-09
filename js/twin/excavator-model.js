/**
 * @file excavator-model.js
 * Réplica 3D PBR modular (Three.js) de la excavadora física RC 1/64 modelo "870" (NO. 555-104)
 * fiel a la fotografía de referencia:
 * - Chasis inferior con bastidor gris de 4 ranuras + orugas negras animadas independientes
 * - Plataforma giratoria ámbar-amarilla con cubierta superior gris oscuro, franja negra y decal "870"
 * - Cabina frontal izquierda BLANCA con cristales tintados oscuros y faro LED funcional (LUZ #7)
 * - Brazo principal curvo ámbar con etiqueta "TRUCK", pistones dobles y pistón de brazo secundario
 * - Brazo secundario ámbar con pistón de cucharón y cucharón metálico gris con 4 dientes
 * - Incluye método opcional loadExternalGlb para modelos glTF/GLB externos.
 */

import {
  EXCAVATOR_DIMENSIONS_MM,
  EXCAVATOR_VISUAL_PALETTE,
  HIERARCHY_NODE_NAMES,
  SCENE_UNITS_PER_MM
} from './excavator-spec.js';
import { computePistonGeometry } from './kinematics-engine.js';

const S = SCENE_UNITS_PER_MM; // 100 mm -> 1.0 unidad Three.js

function create970BadgeTexture(THREE) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#e89c19';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Franja horizontal oscura superior e inferior
  ctx.fillStyle = '#1d222b';
  ctx.fillRect(0, 8, canvas.width, 8);
  ctx.fillRect(0, canvas.height - 14, canvas.width, 10);

  // Texto "970" y "TOP" fiel a la fotografía del modelo físico
  ctx.fillStyle = '#181c22';
  ctx.font = 'bold 42px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('970', 22, 46);

  ctx.font = 'bold 14px system-ui, sans-serif';
  ctx.fillText('TOP', 68, 70);

  // Triángulo de precaución a la derecha
  ctx.strokeStyle = '#181c22';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(155, 62);
  ctx.lineTo(170, 34);
  ctx.lineTo(185, 62);
  ctx.closePath();
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createBadgeTexture(THREE, text, bgColor, fgColor, accentColor = null) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (accentColor) {
    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 0, canvas.width, 14);
    ctx.fillRect(0, canvas.height - 14, canvas.width, 14);
  }

  ctx.fillStyle = fgColor;
  ctx.font = 'bold 54px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createTrackAssembly(THREE, name, xOffset, mats) {
  const trackGroup = new THREE.Group();
  trackGroup.name = name;
  trackGroup.position.set(xOffset, (EXCAVATOR_DIMENSIONS_MM.trackHeight * 0.5) * S, 0);

  const len = EXCAVATOR_DIMENSIONS_MM.trackLength * S;
  const w = EXCAVATOR_DIMENSIONS_MM.trackWidth * S;
  const h = EXCAVATOR_DIMENSIONS_MM.trackHeight * S;
  const wheelR = h * 0.46;
  const straightLen = len - wheelR * 2;

  // Banda negra exterior (cuerpo + 2 extremos redondeados)
  const coreBand = new THREE.Mesh(new THREE.BoxGeometry(w * 0.96, h * 0.96, straightLen), mats.rubber);
  coreBand.castShadow = true;
  coreBand.receiveShadow = true;
  trackGroup.add(coreBand);

  const wheelGeo = new THREE.CylinderGeometry(wheelR, wheelR, w * 0.98, 20);
  wheelGeo.rotateZ(Math.PI / 2);

  const frontWheel = new THREE.Mesh(wheelGeo, mats.rubber);
  frontWheel.position.set(0, 0, straightLen * 0.5);
  frontWheel.castShadow = true;
  trackGroup.add(frontWheel);

  const rearWheel = new THREE.Mesh(wheelGeo, mats.rubber);
  rearWheel.position.set(0, 0, -straightLen * 0.5);
  rearWheel.castShadow = true;
  trackGroup.add(rearWheel);

  // Bastidor lateral gris metálico con 4 ranuras (fiel a la foto del modelo 870)
  const sideFrame = new THREE.Mesh(new THREE.BoxGeometry(w * 1.06, h * 0.62, straightLen * 0.92), mats.trackFrame);
  sideFrame.castShadow = true;
  sideFrame.receiveShadow = true;
  trackGroup.add(sideFrame);

  for (let i = 0; i < 4; i += 1) {
    const slotZ = -straightLen * 0.34 + i * (straightLen * 0.226);
    const slot = new THREE.Mesh(new THREE.BoxGeometry(w * 1.1, h * 0.3, straightLen * 0.11), mats.darkSteel);
    slot.position.set(0, 0, slotZ);
    trackGroup.add(slot);
  }

  // Rodillos extremos visibles en gris oscuro
  const hubGeo = new THREE.CylinderGeometry(wheelR * 0.55, wheelR * 0.55, w * 1.08, 16);
  hubGeo.rotateZ(Math.PI / 2);
  const frontHub = new THREE.Mesh(hubGeo, mats.darkSteel);
  frontHub.position.set(0, 0, straightLen * 0.5);
  trackGroup.add(frontHub);

  const rearHub = new THREE.Mesh(hubGeo, mats.darkSteel);
  rearHub.position.set(0, 0, -straightLen * 0.5);
  trackGroup.add(rearHub);

  // Tacos móviles animados alrededor del perímetro de la oruga
  const cleats = [];
  const cleatCount = 14;
  const cleatGeo = new THREE.BoxGeometry(w * 1.02, 0.014, 0.028);
  for (let i = 0; i < cleatCount; i += 1) {
    const cleat = new THREE.Mesh(cleatGeo, mats.darkSteel);
    trackGroup.add(cleat);
    cleats.push({ mesh: cleat, basePhase: i / cleatCount });
  }

  function updateTreadPhase(offset) {
    const perimeter = 2 * straightLen + 2 * Math.PI * wheelR;
    const topEnd = straightLen / perimeter;
    const frontArcEnd = topEnd + (Math.PI * wheelR) / perimeter;
    const botEnd = frontArcEnd + straightLen / perimeter;

    for (const item of cleats) {
      let u = (item.basePhase + offset) % 1;
      if (u < 0) u += 1;

      if (u < topEnd) {
        const t = u / topEnd;
        item.mesh.position.set(0, wheelR, -straightLen * 0.5 + t * straightLen);
        item.mesh.rotation.x = 0;
      } else if (u < frontArcEnd) {
        const t = (u - topEnd) / (frontArcEnd - topEnd);
        const ang = t * Math.PI;
        item.mesh.position.set(0, Math.cos(ang) * wheelR, straightLen * 0.5 + Math.sin(ang) * wheelR);
        item.mesh.rotation.x = ang;
      } else if (u < botEnd) {
        const t = (u - frontArcEnd) / (botEnd - frontArcEnd);
        item.mesh.position.set(0, -wheelR, straightLen * 0.5 - t * straightLen);
        item.mesh.rotation.x = Math.PI;
      } else {
        const t = (u - botEnd) / (1 - botEnd);
        const ang = Math.PI + t * Math.PI;
        item.mesh.position.set(0, Math.cos(ang) * wheelR, -straightLen * 0.5 + Math.sin(ang) * wheelR);
        item.mesh.rotation.x = ang;
      }
    }
  }

  updateTreadPhase(0);
  return { group: trackGroup, updateTreadPhase };
}

function createDynamicPiston(THREE, name, barrelRadius, rodRadius, mats) {
  const group = new THREE.Group();
  group.name = name;

  const barrelGeo = new THREE.CylinderGeometry(barrelRadius, barrelRadius, 1, 12);
  barrelGeo.translate(0, 0.5, 0);
  const barrel = new THREE.Mesh(barrelGeo, mats.darkSteel);
  barrel.castShadow = true;

  const rodGeo = new THREE.CylinderGeometry(rodRadius, rodRadius, 1, 12);
  rodGeo.translate(0, 0.5, 0);
  const rod = new THREE.Mesh(rodGeo, mats.chrome);
  rod.castShadow = true;

  group.add(barrel);
  group.add(rod);

  const upVec = new THREE.Vector3(0, 1, 0);
  const dirVec = new THREE.Vector3();

  function updateBetweenWorldPoints(worldA, worldB, parentObj) {
    const localA = parentObj.worldToLocal(worldA.clone());
    const localB = parentObj.worldToLocal(worldB.clone());
    const geom = computePistonGeometry(localA, localB);
    if (geom.length < 1e-5) return;

    dirVec.set(geom.direction.x, geom.direction.y, geom.direction.z);
    group.position.copy(localA);
    group.quaternion.setFromUnitVectors(upVec, dirVec);

    const barrelLen = geom.length * 0.56;
    barrel.scale.set(1, barrelLen, 1);
    rod.position.set(0, barrelLen * 0.82, 0);
    rod.scale.set(1, Math.max(0.01, geom.length - barrelLen * 0.82), 1);
  }

  return { group, updateBetweenWorldPoints };
}

/**
 * Construye la réplica PBR fiel de la excavadora 1/64 "870" dentro de un objeto THREE inyectado.
 */
export function buildExcavatorModel(THREE) {
  const P = EXCAVATOR_VISUAL_PALETTE;
  const mats = {
    amber: new THREE.MeshStandardMaterial({ color: P.amberBody, roughness: 0.36, metalness: 0.18 }),
    cabWhite: new THREE.MeshStandardMaterial({ color: P.cabWhite, roughness: 0.28, metalness: 0.08 }),
    glass: new THREE.MeshStandardMaterial({
      color: P.cabGlass,
      emissive: 0xfde68a,
      emissiveIntensity: 0,
      roughness: 0.12,
      metalness: 0.45
    }),
    engineGray: new THREE.MeshStandardMaterial({ color: P.engineCoverGray, roughness: 0.55, metalness: 0.25 }),
    trackFrame: new THREE.MeshStandardMaterial({ color: P.trackFrameGray, roughness: 0.48, metalness: 0.35 }),
    rubber: new THREE.MeshStandardMaterial({ color: P.trackRubber, roughness: 0.88, metalness: 0.05 }),
    darkSteel: new THREE.MeshStandardMaterial({ color: P.darkSteel, roughness: 0.42, metalness: 0.55 }),
    bucket: new THREE.MeshStandardMaterial({ color: P.bucketMetal, roughness: 0.32, metalness: 0.72 }),
    chrome: new THREE.MeshStandardMaterial({ color: P.chromeRod, roughness: 0.14, metalness: 0.92 }),
    stripe: new THREE.MeshStandardMaterial({ color: P.stripeBlack, roughness: 0.5, metalness: 0.2 }),
    redAccent: new THREE.MeshStandardMaterial({ color: P.accentRed, roughness: 0.4, metalness: 0.1 }),
    headlight: new THREE.MeshStandardMaterial({
      color: P.headlightOff,
      emissive: P.headlightOn,
      emissiveIntensity: 0
    })
  };

  // Texturas de calcomanía fieles a la foto ("970 TOP" y "TRUCK")
  const tex970 = create970BadgeTexture(THREE);
  const mat870 = tex970
    ? new THREE.MeshStandardMaterial({ map: tex970, roughness: 0.38, metalness: 0.15 })
    : mats.amber;

  const texTruck = createBadgeTexture(THREE, 'TRUCK', '#e89c19', '#b91c1c');
  const matTruck = texTruck
    ? new THREE.MeshStandardMaterial({ map: texTruck, roughness: 0.38, metalness: 0.15 })
    : mats.amber;

  // 1. RAÍZ Y CHASIS INFERIOR
  const root = new THREE.Group();
  root.name = HIERARCHY_NODE_NAMES.root;

  const chassis = new THREE.Group();
  chassis.name = HIERARCHY_NODE_NAMES.chassis;
  root.add(chassis);

  const halfGauge = (EXCAVATOR_DIMENSIONS_MM.trackGaugeCenters * 0.5) * S;
  const trackLeft = createTrackAssembly(THREE, HIERARCHY_NODE_NAMES.trackLeft, halfGauge, mats);
  const trackRight = createTrackAssembly(THREE, HIERARCHY_NODE_NAMES.trackRight, -halfGauge, mats);
  chassis.add(trackLeft.group);
  chassis.add(trackRight.group);

  // Viga H central y corona de giro
  const hBeam = new THREE.Mesh(new THREE.BoxGeometry(halfGauge * 1.9, 0.085, 0.34), mats.darkSteel);
  hBeam.position.set(0, 0.11, 0);
  hBeam.castShadow = true;
  chassis.add(hBeam);

  const turretRing = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.08, 24), mats.darkSteel);
  turretRing.position.set(0, 0.19, -0.02);
  turretRing.castShadow = true;
  chassis.add(turretRing);

  // Anillos visuales de onda sonora continua (comando SONIDO / MÚSICA #8)
  const soundRing = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.47, 36),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false })
  );
  soundRing.rotation.x = -Math.PI / 2;
  soundRing.position.y = 0.014;
  chassis.add(soundRing);

  const soundRingOuter = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.46, 36),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false })
  );
  soundRingOuter.rotation.x = -Math.PI / 2;
  soundRingOuter.position.y = 0.012;
  chassis.add(soundRingOuter);

  // 2. PLATAFORMA SUPERIOR GIRATORIA (YAW)
  const platform = new THREE.Group();
  platform.name = HIERARCHY_NODE_NAMES.platform;
  platform.position.set(0, 0.24, -0.02);
  chassis.add(platform);

  // Carrocería principal ámbar-amarilla + contrapeso trasero
  const bodyGroup = new THREE.Group();
  bodyGroup.name = HIERARCHY_NODE_NAMES.body;
  platform.add(bodyGroup);

  const deckBase = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.06, 0.72), mats.darkSteel);
  deckBase.position.set(0, 0.02, -0.04);
  deckBase.castShadow = true;
  bodyGroup.add(deckBase);

  const rearBody = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.19, 0.44), mats.amber);
  rearBody.position.set(0, 0.145, -0.17);
  rearBody.castShadow = true;
  rearBody.receiveShadow = true;
  bodyGroup.add(rearBody);

  // Placas laterales con badge "870" y franja negra
  const badgeGeo = new THREE.PlaneGeometry(0.32, 0.11);
  const badgeLeft = new THREE.Mesh(badgeGeo, mat870);
  badgeLeft.position.set(0.233, 0.145, -0.16);
  badgeLeft.rotation.y = Math.PI / 2;
  bodyGroup.add(badgeLeft);

  const badgeRight = new THREE.Mesh(badgeGeo, mat870);
  badgeRight.position.set(-0.233, 0.145, -0.16);
  badgeRight.rotation.y = -Math.PI / 2;
  bodyGroup.add(badgeRight);

  // Cubierta superior de motor gris oscuro + barandal lateral oscuro (fiel a la foto 970 TOP)
  const engineHood = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.075, 0.34), mats.engineGray);
  engineHood.position.set(0, 0.275, -0.17);
  engineHood.castShadow = true;
  bodyGroup.add(engineHood);

  const railBar = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.016, 0.34), mats.darkSteel);
  railBar.position.set(0.2, 0.28, -0.18);
  bodyGroup.add(railBar);
  [-0.04, -0.18, -0.32].forEach((rz) => {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.045, 0.015), mats.darkSteel);
    post.position.set(0.2, 0.255, rz);
    bodyGroup.add(post);
  });

  // Contrapeso trasero redondeado con pilotos rojos
  const counterweight = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.18, 0.08), mats.amber);
  counterweight.position.set(0, 0.14, -0.4);
  counterweight.castShadow = true;
  bodyGroup.add(counterweight);

  const tailLightGeo = new THREE.BoxGeometry(0.06, 0.035, 0.015);
  const tailL = new THREE.Mesh(tailLightGeo, mats.redAccent);
  tailL.position.set(0.15, 0.17, -0.442);
  bodyGroup.add(tailL);
  const tailR = new THREE.Mesh(tailLightGeo, mats.redAccent);
  tailR.position.set(-0.15, 0.17, -0.442);
  bodyGroup.add(tailR);

  // 3. CABINA FRONTAL IZQUIERDA BLANCA (rasgo distintivo exacto de la foto)
  const cab = new THREE.Group();
  cab.name = HIERARCHY_NODE_NAMES.cab;
  cab.position.set(0.125, 0.05, 0.14);
  platform.add(cab);

  const cabLower = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.12, 0.29), mats.cabWhite);
  cabLower.position.set(0, 0.06, 0);
  cabLower.castShadow = true;
  cab.add(cabLower);

  const cabUpperGlass = new THREE.Mesh(new THREE.BoxGeometry(0.195, 0.15, 0.25), mats.glass);
  cabUpperGlass.position.set(0, 0.19, -0.01);
  cabUpperGlass.castShadow = true;
  cab.add(cabUpperGlass);

  // Pilares blancos del marco de cabina
  const pillarGeo = new THREE.BoxGeometry(0.022, 0.165, 0.022);
  [
    [0.095, 0.19, 0.11],
    [-0.095, 0.19, 0.11],
    [0.095, 0.19, -0.125],
    [-0.095, 0.19, -0.125]
  ].forEach(([px, py, pz]) => {
    const p = new THREE.Mesh(pillarGeo, mats.cabWhite);
    p.position.set(px, py, pz);
    cab.add(p);
  });

  const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(0.215, 0.028, 0.29), mats.engineGray);
  cabRoof.position.set(0, 0.28, -0.005);
  cabRoof.castShadow = true;
  cab.add(cabRoof);

  // Rejilla frontal protectora gris oscuro sobre parabrisas (detalle característico de la foto 970 TOP)
  const grillGroup = new THREE.Group();
  grillGroup.position.set(0, 0.145, 0.152);
  [-0.072, -0.036, 0, 0.036, 0.072].forEach((gx) => {
    const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.22, 0.014), mats.engineGray);
    vBar.position.set(gx, 0, 0);
    grillGroup.add(vBar);
  });
  [-0.085, 0, 0.085].forEach((gy) => {
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.175, 0.014, 0.016), mats.engineGray);
    hBar.position.set(0, gy, 0);
    grillGroup.add(hBar);
  });
  cab.add(grillGroup);

  // Baliza / torreta amarilla en techo de cabina + Faro LED frontal (LUZ #7)
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    emissive: 0xf59e0b,
    emissiveIntensity: 0.35,
    roughness: 0.2
  });
  const roofBeacon = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.034, 14), beaconMat);
  roofBeacon.position.set(0, 0.308, -0.02);
  cab.add(roofBeacon);

  const headlamp = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.036, 0.03), mats.headlight);
  headlamp.name = HIERARCHY_NODE_NAMES.cabLight;
  headlamp.position.set(0, 0.286, 0.15);
  cab.add(headlamp);

  // Haz volumétrico translúcido al frente de la cabina (visible de inmediato cuando la luz está encendida)
  const beamGeo = new THREE.ConeGeometry(0.28, 1.05, 18, 1, true);
  beamGeo.translate(0, -0.525, 0);
  beamGeo.rotateX(-Math.PI / 2 + 0.24);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xfef08a,
    transparent: true,
    opacity: 0.18,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const lightBeam = new THREE.Mesh(beamGeo, beamMat);
  lightBeam.position.set(0, 0.28, 0.165);
  cab.add(lightBeam);

  // Luz interior cálida dentro de la cabina (como en la excavadora RC física)
  const cabInteriorLight = new THREE.PointLight(0xfde68a, 0, 1.4, 1.5);
  cabInteriorLight.position.set(0, 0.18, 0.04);
  cab.add(cabInteriorLight);

  const cabSpot = new THREE.SpotLight(0xfff6c4, 0, 6.5, Math.PI / 4.2, 0.48, 1.05);
  cabSpot.position.set(0, 0.285, 0.165);
  const spotTarget = new THREE.Object3D();
  spotTarget.position.set(0, -0.22, 1.55);
  cab.add(spotTarget);
  cabSpot.target = spotTarget;
  cab.add(cabSpot);

  // Soporte frontal derecho para pivote del brazo principal
  const boomMount = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 0.16), mats.darkSteel);
  boomMount.position.set(-0.085, 0.11, 0.21);
  boomMount.castShadow = true;
  platform.add(boomMount);

  // 4. BRAZO PRINCIPAL (BOOM) — pivote en pasador real
  const boomPivot = new THREE.Group();
  boomPivot.name = HIERARCHY_NODE_NAMES.boom;
  boomPivot.position.set(-0.085, 0.15, 0.24);
  platform.add(boomPivot);

  // Tramo 1 del brazo (sube y avanza)
  const boomSeg1 = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.11, 0.48), mats.amber);
  boomSeg1.position.set(0, 0.17, 0.17);
  boomSeg1.rotation.x = -Math.PI / 4;
  boomSeg1.castShadow = true;
  boomPivot.add(boomSeg1);

  // Rodilla reforzada + Tramo 2 del brazo (avanza hacia el pasador del brazo secundario)
  const boomSeg2 = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.095, 0.54), mats.amber);
  boomSeg2.position.set(0, 0.39, 0.56);
  boomSeg2.rotation.x = -0.22;
  boomSeg2.castShadow = true;
  boomPivot.add(boomSeg2);

  // Etiqueta roja/ámbar "TRUCK" en ambos lados del tramo superior
  const truckDecalGeo = new THREE.PlaneGeometry(0.28, 0.07);
  const truckL = new THREE.Mesh(truckDecalGeo, matTruck);
  truckL.position.set(0.046, 0.395, 0.58);
  truckL.rotation.set(0, Math.PI / 2, 0.22);
  boomPivot.add(truckL);
  const truckR = new THREE.Mesh(truckDecalGeo, matTruck);
  truckR.position.set(-0.046, 0.395, 0.58);
  truckR.rotation.set(0, -Math.PI / 2, -0.22);
  boomPivot.add(truckR);

  // Pasadores metálicos visibles
  const pinGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.13, 14);
  pinGeo.rotateZ(Math.PI / 2);
  const boomBasePin = new THREE.Mesh(pinGeo, mats.darkSteel);
  boomPivot.add(boomBasePin);

  // Anclajes reales para pistones del boom y del stick
  const anchorPlatBoomL = new THREE.Object3D();
  anchorPlatBoomL.position.set(-0.025, 0.07, 0.27);
  platform.add(anchorPlatBoomL);

  const anchorPlatBoomR = new THREE.Object3D();
  anchorPlatBoomR.position.set(-0.145, 0.07, 0.27);
  platform.add(anchorPlatBoomR);

  const anchorBoomLowL = new THREE.Object3D();
  anchorBoomLowL.position.set(0.06, 0.26, 0.27);
  boomPivot.add(anchorBoomLowL);

  const anchorBoomLowR = new THREE.Object3D();
  anchorBoomLowR.position.set(-0.06, 0.26, 0.27);
  boomPivot.add(anchorBoomLowR);

  const anchorBoomTopStick = new THREE.Object3D();
  anchorBoomTopStick.position.set(0, 0.44, 0.39);
  boomPivot.add(anchorBoomTopStick);

  // 5. BRAZO SECUNDARIO (STICK) — pivote en punta del brazo principal
  const stickPivot = new THREE.Group();
  stickPivot.name = HIERARCHY_NODE_NAMES.stick;
  stickPivot.position.set(0, 0.45, 0.82);
  boomPivot.add(stickPivot);

  const stickPin = new THREE.Mesh(pinGeo, mats.darkSteel);
  stickPivot.add(stickPin);

  // Cuerno superior del stick (donde empuja el pistón superior) + cuerpo vertical hacia abajo
  const stickHorn = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.14, 0.085), mats.amber);
  stickHorn.position.set(0, 0.06, -0.02);
  stickHorn.castShadow = true;
  stickPivot.add(stickHorn);

  const stickBody = new THREE.Mesh(new THREE.BoxGeometry(0.076, 0.56, 0.088), mats.amber);
  stickBody.position.set(0, -0.26, 0.01);
  stickBody.castShadow = true;
  stickPivot.add(stickBody);

  const anchorStickHorn = new THREE.Object3D();
  anchorStickHorn.position.set(0, 0.12, -0.03);
  stickPivot.add(anchorStickHorn);

  const anchorStickBucketCyl = new THREE.Object3D();
  anchorStickBucketCyl.position.set(0, -0.08, 0.07);
  stickPivot.add(anchorStickBucketCyl);

  // 6. CUCHARÓN METÁLICO GRIS CON 4 DIENTES — pivote en muñeca del stick
  const bucketPivot = new THREE.Group();
  bucketPivot.name = HIERARCHY_NODE_NAMES.bucket;
  bucketPivot.position.set(0, -0.53, 0.01);
  stickPivot.add(bucketPivot);

  const wristPin = new THREE.Mesh(pinGeo, mats.darkSteel);
  bucketPivot.add(wristPin);

  // Orejas oscuras de montaje
  const earGeo = new THREE.BoxGeometry(0.022, 0.09, 0.1);
  const earL = new THREE.Mesh(earGeo, mats.darkSteel);
  earL.position.set(0.055, -0.02, -0.02);
  bucketPivot.add(earL);
  const earR = new THREE.Mesh(earGeo, mats.darkSteel);
  earR.position.set(-0.055, -0.02, -0.02);
  bucketPivot.add(earR);

  // Cuerpo hueco del cucharón metálico (espalda, fondo y 2 placas laterales)
  const bW = EXCAVATOR_DIMENSIONS_MM.bucketWidth * S;
  const bucketBack = new THREE.Mesh(new THREE.BoxGeometry(bW, 0.19, 0.028), mats.bucket);
  bucketBack.position.set(0, -0.12, 0.06);
  bucketBack.rotation.x = 0.25;
  bucketBack.castShadow = true;
  bucketPivot.add(bucketBack);

  const bucketBottom = new THREE.Mesh(new THREE.BoxGeometry(bW, 0.028, 0.25), mats.bucket);
  bucketBottom.position.set(0, -0.2, -0.04);
  bucketBottom.rotation.x = 0.18;
  bucketBottom.castShadow = true;
  bucketPivot.add(bucketBottom);

  const sidePlateGeo = new THREE.BoxGeometry(0.022, 0.19, 0.22);
  const sideL = new THREE.Mesh(sidePlateGeo, mats.bucket);
  sideL.position.set(bW * 0.48, -0.12, -0.02);
  sideL.castShadow = true;
  bucketPivot.add(sideL);

  const sideR = new THREE.Mesh(sidePlateGeo, mats.bucket);
  sideR.position.set(-bW * 0.48, -0.12, -0.02);
  sideR.castShadow = true;
  bucketPivot.add(sideR);

  // 5 dientes delanteros de excavación (contados en la foto de alta resolución 970 TOP)
  const toothGeo = new THREE.ConeGeometry(0.015, 0.068, 4);
  toothGeo.rotateX(-Math.PI / 2);
  for (let i = 0; i < 5; i += 1) {
    const tx = -bW * 0.4 + i * (bW * 0.2);
    const tooth = new THREE.Mesh(toothGeo, mats.bucket);
    tooth.position.set(tx, -0.22, -0.18);
    tooth.castShadow = true;
    bucketPivot.add(tooth);
  }

  const anchorBucketLink = new THREE.Object3D();
  anchorBucketLink.position.set(0, -0.03, 0.085);
  bucketPivot.add(anchorBucketLink);

  // 7. PISTONES HIDRÁULICOS ANIMADOS ENTRE PASADORES REALES
  const pistonBoomL = createDynamicPiston(THREE, HIERARCHY_NODE_NAMES.pistonBoomL, 0.02, 0.012, mats);
  const pistonBoomR = createDynamicPiston(THREE, HIERARCHY_NODE_NAMES.pistonBoomR, 0.02, 0.012, mats);
  const pistonStick = createDynamicPiston(THREE, HIERARCHY_NODE_NAMES.pistonStick, 0.022, 0.013, mats);
  const pistonBucket = createDynamicPiston(THREE, HIERARCHY_NODE_NAMES.pistonBucket, 0.018, 0.011, mats);

  platform.add(pistonBoomL.group);
  platform.add(pistonBoomR.group);
  boomPivot.add(pistonStick.group);
  stickPivot.add(pistonBucket.group);

  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();

  function updateFromPose(pose) {
    root.position.set(pose.x, 0, pose.z);
    root.rotation.y = pose.headingRad;
    platform.rotation.y = pose.cabinYawRad;

    // Signos locales: +boomPitchRad eleva el brazo; +stickPitchRad retrae hacia la cabina; +bucketPitchRad cierra cucharón
    boomPivot.rotation.x = -pose.boomPitchRad;
    stickPivot.rotation.x = pose.stickPitchRad;
    bucketPivot.rotation.x = pose.bucketPitchRad;

    trackLeft.updateTreadPhase(pose.trackLeftOffset);
    trackRight.updateTreadPhase(pose.trackRightOffset);

    // Actualizar matrices del árbol cinemático antes de alinear pistones entre anclajes
    root.updateMatrixWorld(true);

    anchorPlatBoomL.getWorldPosition(tmpA);
    anchorBoomLowL.getWorldPosition(tmpB);
    pistonBoomL.updateBetweenWorldPoints(tmpA, tmpB, platform);

    anchorPlatBoomR.getWorldPosition(tmpA);
    anchorBoomLowR.getWorldPosition(tmpB);
    pistonBoomR.updateBetweenWorldPoints(tmpA, tmpB, platform);

    anchorBoomTopStick.getWorldPosition(tmpA);
    anchorStickHorn.getWorldPosition(tmpB);
    pistonStick.updateBetweenWorldPoints(tmpA, tmpB, boomPivot);

    anchorStickBucketCyl.getWorldPosition(tmpA);
    anchorBucketLink.getWorldPosition(tmpB);
    pistonBucket.updateBetweenWorldPoints(tmpA, tmpB, stickPivot);

    // Faro LED cabina (LUZ #7), resplandor interior, haz frontal y baliza superior
    const lit = Boolean(pose.lightOn);
    mats.headlight.emissiveIntensity = lit ? 3.8 : 0;
    mats.headlight.color.setHex(lit ? P.headlightOn : P.headlightOff);
    mats.glass.emissiveIntensity = lit ? 0.48 : 0;
    cabInteriorLight.intensity = lit ? 2.4 : 0;
    cabSpot.intensity = lit ? 15.0 : 0;
    lightBeam.visible = lit;
    beaconMat.emissiveIntensity = lit ? 2.6 : (pose.soundPulseMs > 0 ? 1.8 : 0.08);

    // Ondas visuales continuas de sonido/música (SONIDO #8)
    if (pose.soundOn) {
      const p1 = Number(pose.soundWavePhase) || 0;
      const p2 = (p1 + 0.5) % 1;
      const s1 = 1 + p1 * 1.15;
      const s2 = 1 + p2 * 1.15;
      soundRing.visible = true;
      soundRingOuter.visible = true;
      soundRing.scale.set(s1, s1, 1);
      soundRing.material.opacity = Math.max(0, 0.72 * (1 - p1));
      soundRingOuter.scale.set(s2, s2, 1);
      soundRingOuter.material.opacity = Math.max(0, 0.55 * (1 - p2));
    } else {
      soundRing.visible = false;
      soundRingOuter.visible = false;
      soundRing.material.opacity = 0;
      soundRingOuter.material.opacity = 0;
    }
  }

  return {
    root,
    parts: {
      chassis,
      trackLeft: trackLeft.group,
      trackRight: trackRight.group,
      platform,
      body: bodyGroup,
      cab,
      boom: boomPivot,
      stick: stickPivot,
      bucket: bucketPivot,
      pistonBoomL: pistonBoomL.group,
      pistonBoomR: pistonBoomR.group,
      pistonStick: pistonStick.group,
      pistonBucket: pistonBucket.group
    },
    updateFromPose
  };
}
