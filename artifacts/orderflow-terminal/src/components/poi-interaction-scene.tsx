import { useEffect, useRef, useState } from 'react';

type Props = {
  side: 'bid' | 'ask' | null;
  attackSide: 'buy' | 'sell' | null;
  attackQty: number;
  attackCount: number;
  wallQty: number;
  wallReferenceQty: number;
  refilling: boolean;
  feedLive: boolean;
  replaying: boolean;
};

type ThreeRuntime = Pick<
  typeof import('three'),
  | 'AmbientLight'
  | 'BoxGeometry'
  | 'DirectionalLight'
  | 'Group'
  | 'GridHelper'
  | 'Mesh'
  | 'MeshBasicMaterial'
  | 'MeshStandardMaterial'
  | 'PerspectiveCamera'
  | 'PointLight'
  | 'Scene'
  | 'SphereGeometry'
  | 'TorusGeometry'
  | 'WebGLRenderer'
>;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export default function PoiInteractionScene(props: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef(props);
  const [unavailable, setUnavailable] = useState(false);
  frameRef.current = props;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let cancelled = false;
    let cleanup = () => {};
    void import('three').then(({
      AmbientLight,
      BoxGeometry,
      DirectionalLight,
      Group,
      GridHelper,
      Mesh,
      MeshBasicMaterial,
      MeshStandardMaterial,
      PerspectiveCamera,
      PointLight,
      Scene,
      SphereGeometry,
      TorusGeometry,
      WebGLRenderer,
    }) => {
      if (cancelled) return;
      const THREE: ThreeRuntime = {
        AmbientLight,
        BoxGeometry,
        DirectionalLight,
        Group,
        GridHelper,
        Mesh,
        MeshBasicMaterial,
        MeshStandardMaterial,
        PerspectiveCamera,
        PointLight,
        Scene,
        SphereGeometry,
        TorusGeometry,
        WebGLRenderer,
      };

      let renderer: InstanceType<typeof WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      } catch (error) {
        console.error('Unable to initialize the POI interaction 3D renderer.', error);
        if (!cancelled) setUnavailable(true);
        return;
      }

      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xc9f9ee, 1.65));
      const keyLight = new THREE.DirectionalLight(0xc2fff0, 2.8);
      keyLight.position.set(-2.2, 4, 4);
      scene.add(keyLight);
      const rimLight = new THREE.PointLight(0xff7188, 1.8, 5);
      rimLight.position.set(1.3, 1.1, 1.2);
      scene.add(rimLight);

      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 30);
      camera.position.set(0, 1.15, 4.1);
      camera.lookAt(0, 0.12, 0);

      const floor = new THREE.GridHelper(4.2, 22, 0x326454, 0x1a3037);
      floor.position.y = -0.42;
      scene.add(floor);

      const wall = new THREE.Group();
      const initialSide = frameRef.current.side;
      const wallColor = initialSide === 'bid' ? 0x45d9ac : 0xf16a80;
      const columns = 4;
      const rows = 7;
      const cellWidth = 0.17;
      const cellHeight = 0.145;
      const cellGap = 0.012;
      const wallWidth = columns * cellWidth + (columns - 1) * cellGap;
      const wallHeight = rows * cellHeight + (rows - 1) * cellGap;
      const wallMaterials: InstanceType<typeof MeshStandardMaterial>[] = [];
      const backingMaterial = new THREE.MeshStandardMaterial({
        color: wallColor,
        emissive: wallColor,
        emissiveIntensity: 0.12,
        metalness: 0.24,
        roughness: 0.44,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
      });
      wallMaterials.push(backingMaterial);
      const backing = new THREE.Mesh(
        new THREE.BoxGeometry(wallWidth + 0.025, wallHeight + 0.025, 0.07),
        backingMaterial,
      );
      backing.position.z = -0.035;
      wall.add(backing);

      const cells: Array<{ material: InstanceType<typeof MeshStandardMaterial> }> = [];
      const cellGeometry = new THREE.BoxGeometry(cellWidth, cellHeight, 0.09);
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const material = new THREE.MeshStandardMaterial({
            color: wallColor,
            emissive: wallColor,
            emissiveIntensity: 0.24,
            metalness: 0.28,
            roughness: 0.3,
            transparent: true,
            opacity: 0.76,
            depthWrite: false,
          });
          wallMaterials.push(material);
          const cell = new THREE.Mesh(cellGeometry, material);
          cell.position.set(
            (column - (columns - 1) / 2) * (cellWidth + cellGap),
            (row - (rows - 1) / 2) * (cellHeight + cellGap),
            0.025,
          );
          wall.add(cell);
          cells.push({ material });
        }
      }
      const sideMaterial = new THREE.MeshStandardMaterial({
        color: initialSide === 'bid' ? 0x1d8873 : 0x9b3c58,
        emissive: wallColor,
        emissiveIntensity: 0.12,
        metalness: 0.36,
        roughness: 0.38,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      wallMaterials.push(sideMaterial);
      const sideFacet = new THREE.Mesh(
        new THREE.BoxGeometry(0.13, wallHeight + 0.015, 0.16),
        sideMaterial,
      );
      sideFacet.position.set(wallWidth / 2 + 0.045, 0, -0.005);
      wall.add(sideFacet);
      const topFacet = new THREE.Mesh(
        new THREE.BoxGeometry(wallWidth + 0.12, 0.085, 0.17),
        sideMaterial,
      );
      topFacet.position.set(0.035, wallHeight / 2 + 0.04, -0.005);
      wall.add(topFacet);
      wall.rotation.y = -0.16;
      wall.rotation.x = -0.025;
      wall.position.set(initialSide === 'bid' ? -0.55 : 0.55, 0, 0);
      scene.add(wall);

      const particleGeometry = new THREE.SphereGeometry(0.035, 8, 8);
      const particles = Array.from({ length: 12 }, (_, index) => {
        const material = new THREE.MeshBasicMaterial({
          color: frameRef.current.attackSide === 'sell' ? 0xf17b80 : 0x65f4bb,
          transparent: true,
          opacity: 0.76,
        });
        const particle = new THREE.Mesh(particleGeometry, material);
        particle.userData.phase = index / 12;
        scene.add(particle);
        return particle;
      });
      const impactX = initialSide === 'bid' ? -0.08 : 0.08;
      const impactY = 0.08;
      const impactCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0xffe6a8, transparent: true, opacity: 0.62 }),
      );
      impactCore.position.set(impactX, impactY, 0.16);
      scene.add(impactCore);
      const impactRings = [0.16, 0.25].map((radius, index) => {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(radius, index === 0 ? 0.018 : 0.01, 8, 36),
          new THREE.MeshBasicMaterial({
            color: index === 0 ? 0xffdfa0 : 0xffbd76,
            transparent: true,
            opacity: 0.7,
          }),
        );
        ring.position.set(impactX, impactY, 0.12 - index * 0.01);
        scene.add(ring);
        return ring;
      });
      const sparks = Array.from({ length: 8 }, (_, index) => {
        const material = new THREE.MeshBasicMaterial({
          color: 0xffd68c,
          transparent: true,
          opacity: 0.5,
        });
        const spark = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.085, 0.01), material);
        const angle = (index / 8) * Math.PI * 2;
        spark.position.set(
          impactX + Math.cos(angle) * 0.21,
          impactY + Math.sin(angle) * 0.21,
          0.14,
        );
        spark.rotation.z = angle;
        scene.add(spark);
        return spark;
      });

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setClearColor(0x000000, 0);
      renderer.domElement.className = 'poi-3d-canvas';
      renderer.domElement.setAttribute('aria-hidden', 'true');
      mount.appendChild(renderer.domElement);

      const resize = () => {
        const { width, height } = mount.getBoundingClientRect();
        if (width <= 0 || height <= 0) return;
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(Math.round(width), Math.round(height), false);
        renderer.render(scene, camera);
      };

      let frameId = 0;
      let visible = true;
      let lastFrameAt = 0;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const renderFrame = (time: number) => {
        if (!visible) return;
        frameId = window.requestAnimationFrame(renderFrame);
        if (time - lastFrameAt < 1000 / 30) return;
        lastFrameAt = time;
        const current = frameRef.current;
        const direction = current.side === 'bid' ? -1 : 1;
        const reference = Math.max(current.wallReferenceQty, current.wallQty, 0);
        const wallStrength = reference > 0 ? clamp(current.wallQty / reference, 0.12, 1) : 0.12;
        const wallScale = 0.88 + wallStrength * 0.14;
        wall.scale.set(wallScale, 0.82 + wallStrength * 0.28, 0.96);
        wall.position.x = direction * 0.55;
        wallMaterials.forEach((material) => {
          material.color.setHex(current.side === 'bid' ? 0x45d9ac : 0xf16a80);
          material.emissive.setHex(current.side === 'bid' ? 0x45d9ac : 0xf16a80);
          material.emissiveIntensity = current.refilling ? 0.62 : 0.16 + wallStrength * 0.2;
          material.opacity = current.wallQty > 0 ? 0.48 + wallStrength * 0.38 : 0.12;
        });
        sideMaterial.color.setHex(current.side === 'bid' ? 0x1d8873 : 0x9b3c58);
        cells.forEach(({ material }, index) => {
          const row = Math.floor(index / columns);
          const pulse = current.refilling ? (Math.sin(time * 0.006 + row) + 1) * 0.08 : 0;
          material.opacity = current.wallQty > 0 ? 0.58 + wallStrength * 0.25 + pulse : 0.1;
        });

        const active = (current.feedLive || current.replaying) && current.attackQty > 0 && current.attackCount > 0;
        const activity = clamp(current.attackCount / 12, 0.12, 1);
        particles.forEach((particle, index) => {
          const phase = ((time * (reducedMotion ? 0 : 0.00022 + activity * 0.00022) + Number(particle.userData.phase)) % 1 + 1) % 1;
          const travel = phase * 1.75;
          particle.position.set(
            direction > 0 ? -1.45 + travel : 1.45 - travel,
            -0.12 + Math.sin(phase * Math.PI * 2 + index) * 0.16,
            0.08 + (index % 3) * 0.08,
          );
          const material = particle.material as InstanceType<typeof MeshBasicMaterial>;
          material.color.setHex(current.attackSide === 'sell' ? 0xff817f : 0x65f4bb);
          material.opacity = active && index < Math.max(2, Math.ceil(activity * particles.length)) ? 0.78 : 0.08;
        });
        const impactPulse = active && !reducedMotion ? (Math.sin(time * 0.009) + 1) / 2 : 0;
        impactCore.scale.setScalar(active ? 0.8 + impactPulse * 0.7 : 0.45);
        (impactCore.material as InstanceType<typeof MeshBasicMaterial>).opacity = active ? 0.45 + impactPulse * 0.5 : 0.12;
        impactRings.forEach((ring, index) => {
          const ringPulse = active && !reducedMotion ? (Math.sin(time * 0.008 - index * 0.9) + 1) / 2 : 0;
          ring.scale.setScalar(active ? 0.78 + ringPulse * (index ? 0.55 : 0.75) : 0.68);
          (ring.material as InstanceType<typeof MeshBasicMaterial>).opacity = active ? 0.32 + ringPulse * 0.62 : 0.08;
        });
        sparks.forEach((spark, index) => {
          spark.scale.set(1, active ? 0.7 + impactPulse * (1 + index % 3) : 0.35, 1);
          (spark.material as InstanceType<typeof MeshBasicMaterial>).opacity = active ? 0.28 + impactPulse * 0.7 : 0.05;
        });
        if (!reducedMotion) {
          camera.position.x = Math.sin(time * 0.00023) * 0.12;
          camera.lookAt(0, 0.12, 0);
        }
        renderer.render(scene, camera);
      };
      const start = () => {
        if (!frameId && visible) frameId = window.requestAnimationFrame(renderFrame);
      };
      const stop = () => {
        if (frameId) window.cancelAnimationFrame(frameId);
        frameId = 0;
      };
      const intersectionObserver = typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            visible = Boolean(entry?.isIntersecting);
            if (visible) start();
            else stop();
          })
        : null;
      intersectionObserver?.observe(mount);
      const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
      resizeObserver?.observe(mount);
      if (!resizeObserver) window.addEventListener('resize', resize);
      resize();
      start();

      cleanup = () => {
        stop();
        intersectionObserver?.disconnect();
        resizeObserver?.disconnect();
        window.removeEventListener('resize', resize);
        const disposedGeometries = new Set<object>();
        const disposedMaterials = new Set<object>();
        scene.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          if (!disposedGeometries.has(object.geometry)) {
            object.geometry.dispose();
            disposedGeometries.add(object.geometry);
          }
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((material) => {
            if (disposedMaterials.has(material)) return;
            material.dispose();
            disposedMaterials.add(material);
          });
        });
        renderer.dispose();
        renderer.domElement.remove();
      };
    }).catch((error: unknown) => {
      console.error('Unable to load Three.js for the POI interaction scene.', error);
      if (!cancelled) setUnavailable(true);
    });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);

  const flowActive = (props.feedLive || props.replaying) && props.attackQty > 0 && props.attackCount > 0;
  const wallLabel = props.side === 'bid' ? 'BID SUPPORT WALL' : props.side === 'ask' ? 'ASK RESISTANCE WALL' : 'WAITING FOR POI';

  return <div
    className={`poi-3d-scene ${props.side ?? 'neutral'}${flowActive ? ' flow-active' : ''}`}
    role="img"
    aria-label={`${wallLabel}; current visible quantity ${props.wallQty.toLocaleString('en-US', { maximumFractionDigits: 3 })}; particles show ${props.attackSide ?? 'market'} flow only when recent trades are available.`}
    data-testid="poi-3d-scene"
  >
    <div className="poi-3d-axis"><span>AGGRESSOR FLOW</span><i /><b>{wallLabel}</b></div>
    <div ref={mountRef} className="poi-3d-mount" />
    {unavailable && <div className="poi-3d-unavailable">WebGL unavailable · 3D scene could not start</div>}
    <div className="poi-3d-caption">
      <span>{props.replaying ? 'RECENT TAPE PLAYBACK' : props.feedLive ? 'LIVE TRADE FLOW' : 'WAITING FOR LIVE TRADES'}</span>
      <strong>{props.wallQty > 0 ? `${props.wallQty.toLocaleString('en-US', { maximumFractionDigits: 3 })} QTY VISIBLE` : 'NO VISIBLE DEPTH'}</strong>
    </div>
  </div>;
}
