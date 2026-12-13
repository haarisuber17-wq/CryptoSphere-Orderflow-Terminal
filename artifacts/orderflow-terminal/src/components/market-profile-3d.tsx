import { useEffect, useRef, useState } from 'react';
import type {
  BufferGeometry,
  Group,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import type { MarketProfileBin, MarketProfileMode } from '@/utils/market-profile';

type MarketProfile3DProps = {
  bins: MarketProfileBin[];
  mode: MarketProfileMode;
};

type ThreeRuntime = Pick<
  typeof import('three'),
  | 'AmbientLight'
  | 'BoxGeometry'
  | 'DirectionalLight'
  | 'EdgesGeometry'
  | 'Group'
  | 'LineBasicMaterial'
  | 'LineSegments'
  | 'Mesh'
  | 'MeshStandardMaterial'
  | 'OrthographicCamera'
  | 'Scene'
  | 'WebGLRenderer'
>;

export default function MarketProfile3D({ bins, mode }: MarketProfile3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const threeRef = useRef<ThreeRuntime | null>(null);
  const sceneRef = useRef<Scene | null>(null);
  const cameraRef = useRef<OrthographicCamera | null>(null);
  const rendererRef = useRef<WebGLRenderer | null>(null);
  const groupRef = useRef<Group | null>(null);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let cancelled = false;
    let cleanupRenderer = () => {};
    void import('three')
      .then(({
        AmbientLight,
        BoxGeometry,
        DirectionalLight,
        EdgesGeometry,
        Group,
        LineBasicMaterial,
        LineSegments,
        Mesh,
        MeshStandardMaterial,
        OrthographicCamera,
        Scene,
        WebGLRenderer,
      }) => {
        if (cancelled) return;

        const THREE: ThreeRuntime = {
          AmbientLight,
          BoxGeometry,
          DirectionalLight,
          EdgesGeometry,
          Group,
          LineBasicMaterial,
          LineSegments,
          Mesh,
          MeshStandardMaterial,
          OrthographicCamera,
          Scene,
          WebGLRenderer,
        };
        threeRef.current = THREE;

        let renderer: WebGLRenderer;
        try {
          renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
        } catch (error) {
          console.error('Unable to initialize the 3D market profile renderer.', error);
          if (!cancelled) setUnavailable(true);
          return;
        }

        const scene = new THREE.Scene();
        scene.add(new THREE.AmbientLight(0xd8fff4, 1.4));
        const keyLight = new THREE.DirectionalLight(0xb9f9e9, 2.5);
        keyLight.position.set(-2, 4, 5);
        scene.add(keyLight);

        const camera = new THREE.OrthographicCamera(-0.58, 0.58, 0.58, -0.58, 0.1, 100);
        camera.position.set(1.15, 0.85, 2.8);
        camera.lookAt(0, 0, 0);

        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.setClearColor(0x000000, 0);
        renderer.domElement.className = 'market-profile-canvas';
        renderer.domElement.setAttribute('aria-hidden', 'true');
        mount.appendChild(renderer.domElement);
        sceneRef.current = scene;
        cameraRef.current = camera;
        rendererRef.current = renderer;

        const resize = () => {
          const { width, height } = mount.getBoundingClientRect();
          if (width <= 0 || height <= 0) return;
          const aspect = width / height;
          camera.left = -aspect * 0.58;
          camera.right = aspect * 0.58;
          camera.top = 0.58;
          camera.bottom = -0.58;
          camera.updateProjectionMatrix();
          renderer.setSize(Math.round(width), Math.round(height), false);
          renderer.render(scene, camera);
        };

        let targetRotation = -0.22;
        let dragging = false;
        let lastPointerX = 0;
        const pointerDown = (event: PointerEvent) => {
          dragging = true;
          lastPointerX = event.clientX;
          mount.setPointerCapture(event.pointerId);
        };
        const pointerMove = (event: PointerEvent) => {
          if (!dragging) return;
          targetRotation += (event.clientX - lastPointerX) * 0.008;
          lastPointerX = event.clientX;
        };
        const pointerUp = () => { dragging = false; };
        mount.addEventListener('pointerdown', pointerDown);
        mount.addEventListener('pointermove', pointerMove);
        mount.addEventListener('pointerup', pointerUp);
        mount.addEventListener('pointercancel', pointerUp);

        let frameId = 0;
        let visible = true;
        const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let lastFrameAt = 0;
        const renderFrame = (time: number) => {
          if (!visible) return;
          frameId = window.requestAnimationFrame(renderFrame);
          if (time - lastFrameAt < 1000 / 30) return;
          lastFrameAt = time;
          const group = groupRef.current;
          if (group) {
            const orbit = prefersReducedMotion ? 0 : Math.sin(time * 0.00032) * 0.045;
            group.rotation.y += (targetRotation + orbit - group.rotation.y) * 0.075;
            group.children.forEach((child) => {
              child.scale.y += (1 - child.scale.y) * 0.09;
            });
          }
          renderer.render(scene, camera);
        };
        const startAnimation = () => {
          if (!frameId && visible) frameId = window.requestAnimationFrame(renderFrame);
        };
        const stopAnimation = () => {
          if (frameId) window.cancelAnimationFrame(frameId);
          frameId = 0;
        };

        let intersectionObserver: IntersectionObserver | undefined;
        if (typeof IntersectionObserver !== 'undefined') {
          intersectionObserver = new IntersectionObserver(([entry]) => {
            visible = Boolean(entry?.isIntersecting);
            if (visible) startAnimation();
            else stopAnimation();
          });
          intersectionObserver.observe(mount);
        }

        let resizeObserver: ResizeObserver | undefined;
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(resize);
          resizeObserver.observe(mount);
        } else {
          window.addEventListener('resize', resize);
        }
        resize();
        startAnimation();
        setReady(true);

        cleanupRenderer = () => {
          stopAnimation();
          intersectionObserver?.disconnect();
          resizeObserver?.disconnect();
          window.removeEventListener('resize', resize);
          mount.removeEventListener('pointerdown', pointerDown);
          mount.removeEventListener('pointermove', pointerMove);
          mount.removeEventListener('pointerup', pointerUp);
          mount.removeEventListener('pointercancel', pointerUp);
          scene.clear();
          renderer.dispose();
          renderer.domElement.remove();
          sceneRef.current = null;
          cameraRef.current = null;
          rendererRef.current = null;
          groupRef.current = null;
          threeRef.current = null;
        };
      })
      .catch((error: unknown) => {
        console.error('Unable to load Three.js for the 3D market profile.', error);
        if (!cancelled) setUnavailable(true);
      });

    return () => {
      cancelled = true;
      cleanupRenderer();
    };
  }, []);

  useEffect(() => {
    const THREE = threeRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const renderer = rendererRef.current;
    if (!THREE || !scene || !camera || !renderer) return;

    const group = new THREE.Group();
    const geometries: BufferGeometry[] = [];
    const materials = {
      buy: new THREE.MeshStandardMaterial({
        color: '#46d9b4',
        emissive: '#0a513f',
        emissiveIntensity: 0.55,
        metalness: 0.22,
        roughness: 0.32,
      }),
      sell: new THREE.MeshStandardMaterial({
        color: '#ef6f6a',
        emissive: '#5d211f',
        emissiveIntensity: 0.48,
        metalness: 0.18,
        roughness: 0.36,
      }),
      tpo: new THREE.MeshStandardMaterial({
        color: '#69d9e8',
        emissive: '#0d5360',
        emissiveIntensity: 0.62,
        metalness: 0.24,
        roughness: 0.3,
      }),
      poc: new THREE.LineBasicMaterial({ color: '#f3bd58', transparent: true, opacity: 0.98 }),
    };
    const maxMetric = Math.max(
      1,
      ...bins.map((bin) => mode === 'tpo' ? bin.tpoCount : bin.volume),
    );
    const binHeight = Math.min(0.052, 0.74 / Math.max(1, bins.length));
    const leftEdge = -0.48;
    const depth = 0.16;

    const addBar = (width: number, x: number, y: number, material: InstanceType<ThreeRuntime['MeshStandardMaterial']>, isPoc: boolean) => {
      if (width <= 0.001) return;
      const geometry = new THREE.BoxGeometry(width, binHeight, depth);
      geometries.push(geometry);
      const bar = new THREE.Mesh(geometry, material);
      bar.position.set(x, y, 0);
      bar.scale.y = 0.08;
      group.add(bar);

      if (isPoc) {
        const outlineGeometry = new THREE.EdgesGeometry(geometry);
        geometries.push(outlineGeometry);
        bar.add(new THREE.LineSegments(outlineGeometry, materials.poc));
      }
    };

    bins.forEach((bin, index) => {
      const y = 0.37 - ((index + 0.5) / Math.max(1, bins.length)) * 0.74;
      const metric = mode === 'tpo' ? bin.tpoCount : bin.volume;
      const totalWidth = (metric / maxMetric) * 0.88;

      if (mode === 'tpo') {
        addBar(totalWidth, leftEdge + totalWidth / 2, y, materials.tpo, bin.isPoc);
      } else {
        const directionalVolume = bin.buyVolume + bin.sellVolume;
        const buyRatio = directionalVolume > 0 ? bin.buyVolume / directionalVolume : 0.5;
        const buyWidth = totalWidth * buyRatio;
        const sellWidth = totalWidth - buyWidth;
        addBar(buyWidth, leftEdge + buyWidth / 2, y, materials.buy, bin.isPoc);
        addBar(sellWidth, leftEdge + buyWidth + sellWidth / 2, y, materials.sell, bin.isPoc);
      }
    });

    scene.add(group);
    groupRef.current = group;
    renderer.render(scene, camera);

    return () => {
      scene.remove(group);
      geometries.forEach((geometry) => geometry.dispose());
      Object.values(materials).forEach((material) => material.dispose());
      if (groupRef.current === group) groupRef.current = null;
    };
  }, [bins, mode, ready]);

  return (
    <div
      ref={mountRef}
      className={`market-profile-3d${ready ? ' is-ready' : ''}${unavailable ? ' is-unavailable' : ''}`}
      role="img"
      aria-label={`Interactive three-dimensional ${mode} market profile. Drag to rotate.`}
    >
      {!ready && !unavailable && <span className="market-profile-3d-status">BUILDING 3D PROFILE</span>}
      {unavailable && <span className="market-profile-3d-status">3D VIEW UNAVAILABLE · DATA PROFILE REMAINS ACTIVE</span>}
      {ready && <span className="market-profile-3d-hint">DRAG TO ROTATE</span>}
    </div>
  );
}
