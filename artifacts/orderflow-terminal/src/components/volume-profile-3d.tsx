import { useEffect, useRef, useState } from 'react';
import type {
  BufferGeometry,
  Material,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import type { VolumeProfileNode } from '@/utils/orderflow';

type VolumeProfile3DProps = {
  profile: VolumeProfileNode[];
  minPrice: number;
  maxPrice: number;
  chartWidth: number;
  chartHeight: number;
  plotTop: number;
  plotBottom: number;
  axisPadding: number;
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

export default function VolumeProfile3D({
  profile,
  minPrice,
  maxPrice,
  chartWidth,
  chartHeight,
  plotTop,
  plotBottom,
  axisPadding,
}: VolumeProfile3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const threeRef = useRef<ThreeRuntime | null>(null);
  const sceneRef = useRef<Scene | null>(null);
  const cameraRef = useRef<OrthographicCamera | null>(null);
  const rendererRef = useRef<WebGLRenderer | null>(null);
  const [profileFrame, setProfileFrame] = useState(() => ({ profile, minPrice, maxPrice }));
  const latestProfileFrameRef = useRef(profileFrame);
  const [ready, setReady] = useState(false);
  latestProfileFrameRef.current = { profile, minPrice, maxPrice };

  useEffect(() => {
    const timer = window.setInterval(() => {
      const latest = latestProfileFrameRef.current;
      setProfileFrame((current) => current === latest ? current : latest);
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let cancelled = false;
    let cleanupRenderer = () => {};
    void import('three')
      .then(
        ({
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
            renderer = new THREE.WebGLRenderer({
              alpha: true,
              antialias: true,
            });
          } catch (error) {
            console.error(
              'Unable to initialize the 3D volume profile renderer.',
              error,
            );
            return;
          }

          const scene = new THREE.Scene();
          scene.add(new THREE.AmbientLight(0xffffff, 1.15));
          const keyLight = new THREE.DirectionalLight(0xc9f9ee, 2.2);
          keyLight.position.set(-3, 5, 7);
          scene.add(keyLight);

          const camera = new THREE.OrthographicCamera(
            -1,
            1,
            0.5,
            -0.5,
            0.1,
            100,
          );
          camera.position.set(0, 0, 10);
          camera.lookAt(0, 0, 0);

          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
          renderer.setClearColor(0x000000, 0);
          renderer.domElement.className = 'volume-profile-canvas';
          renderer.domElement.setAttribute('aria-hidden', 'true');
          mount.appendChild(renderer.domElement);
          sceneRef.current = scene;
          cameraRef.current = camera;
          rendererRef.current = renderer;

          const resize = () => {
            const { width, height } = mount.getBoundingClientRect();
            if (width <= 0 || height <= 0) return;
            const aspect = width / height;
            camera.left = -aspect / 2;
            camera.right = aspect / 2;
            camera.top = 0.5;
            camera.bottom = -0.5;
            camera.updateProjectionMatrix();
            renderer.setSize(Math.round(width), Math.round(height), false);
            renderer.render(scene, camera);
          };

          let observer: ResizeObserver | undefined;
          if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(resize);
            observer.observe(mount);
          } else {
            window.addEventListener('resize', resize);
          }
          resize();
          cleanupRenderer = () => {
            observer?.disconnect();
            window.removeEventListener('resize', resize);
            scene.clear();
            renderer.dispose();
            renderer.domElement.remove();
            sceneRef.current = null;
            cameraRef.current = null;
            rendererRef.current = null;
            threeRef.current = null;
          };
          setReady(true);
        },
      )
      .catch((error: unknown) => {
        console.error(
          'Unable to load Three.js for the 3D volume profile.',
          error,
        );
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
        emissiveIntensity: 0.45,
        metalness: 0.18,
        roughness: 0.36,
      }),
      sell: new THREE.MeshStandardMaterial({
        color: '#ef6f6a',
        emissive: '#5d211f',
        emissiveIntensity: 0.45,
        metalness: 0.18,
        roughness: 0.36,
      }),
      poc: new THREE.LineBasicMaterial({
        color: '#f3bd58',
        transparent: true,
        opacity: 0.95,
      }),
    };
    const maxVolume = Math.max(1, ...profileFrame.profile.map((node) => node.volume));
    const maxBarLength = (camera.right - camera.left) * 0.78;
    const binHeight = Math.min(0.055, 0.66 / Math.max(1, profileFrame.profile.length));
    const priceSpan = profileFrame.maxPrice - profileFrame.minPrice || 1;
    const depth = 0.14;

    profileFrame.profile.forEach((node) => {
      const y = (node.price - profileFrame.minPrice) / priceSpan - 0.5;
      const buyWidth = (maxBarLength * Math.max(0, node.buyVolume)) / maxVolume;
      const sellWidth =
        (maxBarLength * Math.max(0, node.sellVolume)) / maxVolume;
      const gap = maxBarLength * 0.025;

      const addBar = (width: number, x: number, material: Material) => {
        if (width <= 0.001) return;
        const geometry = new THREE.BoxGeometry(width, binHeight, depth);
        geometries.push(geometry);
        const bar = new THREE.Mesh(geometry, material);
        bar.position.set(x, y, 0);
        bar.rotation.y = -0.2;
        group.add(bar);
        if (node.isPoc) {
          const outlineGeometry = new THREE.EdgesGeometry(geometry);
          geometries.push(outlineGeometry);
          const outline = new THREE.LineSegments(
            outlineGeometry,
            materials.poc,
          );
          bar.add(outline);
        }
      };

      addBar(buyWidth, -(buyWidth / 2 + gap / 2), materials.buy);
      addBar(sellWidth, sellWidth / 2 + gap / 2, materials.sell);
    });

    scene.add(group);
    renderer.render(scene, camera);

    return () => {
      scene.remove(group);
      geometries.forEach((geometry) => geometry.dispose());
      Object.values(materials).forEach((material) => material.dispose());
    };
  }, [profileFrame, ready]);

  const overlayWidth = 120;
  const style = {
    left: `${((chartWidth - axisPadding - overlayWidth) / chartWidth) * 100}%`,
    top: `${(plotTop / chartHeight) * 100}%`,
    width: `${(overlayWidth / chartWidth) * 100}%`,
    height: `${((chartHeight - plotTop - plotBottom) / chartHeight) * 100}%`,
  };

  return (
    <div
      ref={mountRef}
      className={`volume-profile-3d${ready ? ' is-ready' : ''}`}
      style={style}
      role="img"
      aria-label="Three-dimensional volume profile by price level: green columns show buying pressure, red columns show selling pressure, and gold outlines mark the point of control."
    />
  );
}
