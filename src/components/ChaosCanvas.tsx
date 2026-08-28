import React, { useRef, useMemo, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import { OrbitControls, Stars } from '@react-three/drei';
import * as THREE from 'three';
import { ATTRACTORS, rk4, Vector3 } from '../lib/chaos';

interface ChaosCanvasProps {
  attractorId: string;
  maxPoints?: number;
  speed?: number;
}

export function ChaosAttractor({ attractorId, maxPoints = 50000, speed = 5 }: ChaosCanvasProps) {
  const lineRef = useRef<THREE.Line>(null);
  const config = ATTRACTORS[attractorId];
  
  // State for the simulation
  const state = useRef<{
    currentPos: Vector3;
    points: Float32Array;
    count: number;
  }>({
    currentPos: [...config.initial],
    points: new Float32Array(maxPoints * 3),
    count: 0
  });

  // Reset when attractor changes
  useEffect(() => {
    state.current.currentPos = [...config.initial];
    state.current.count = 0;
    state.current.points.fill(0);
    if (lineRef.current) {
      lineRef.current.geometry.setDrawRange(0, 0);
      lineRef.current.geometry.attributes.position.needsUpdate = true;
    }
  }, [attractorId]);

  useFrame(() => {
    if (!lineRef.current) return;
    
    const { currentPos, points } = state.current;
    
    // Perform multiple integration steps per frame for speed
    for (let i = 0; i < speed; i++) {
      const nextPos = rk4(currentPos, config.dt, config.params, config.compute);
      
      // Update position
      currentPos[0] = nextPos[0];
      currentPos[1] = nextPos[1];
      currentPos[2] = nextPos[2];
      
      // Store in buffer
      const idx = state.current.count % maxPoints;
      points[idx * 3] = currentPos[0];
      points[idx * 3 + 1] = currentPos[1];
      points[idx * 3 + 2] = currentPos[2];
      
      state.current.count++;
    }

    const drawCount = Math.min(state.current.count, maxPoints);
    lineRef.current.geometry.setDrawRange(0, drawCount);
    lineRef.current.geometry.attributes.position.needsUpdate = true;
  });

  const material = useMemo(() => {
    return new THREE.LineBasicMaterial({
      color: new THREE.Color(config.color),
      linewidth: 1,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending
    });
  }, [config.color]);

  const scale = attractorId === 'lorenz' ? 0.05 : attractorId === 'chen' ? 0.03 : 0.08;

  return (
    <group scale={[scale, scale, scale]}>
      <line ref={lineRef}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            count={maxPoints}
            array={state.current.points}
            itemSize={3}
          />
        </bufferGeometry>
        <primitive object={material} attach="material" />
      </line>
    </group>
  );
}

export function ChaosScene({ attractorId }: { attractorId: string }) {
  return (
    <>
      <color attach="background" args={['#02040a']} />
      <ambientLight intensity={0.5} />
      <Stars radius={100} depth={50} count={5000} factor={4} saturation={0} fade speed={1} />
      <ChaosAttractor attractorId={attractorId} />
      <OrbitControls autoRotate autoRotateSpeed={1.0} enablePan={false} />
    </>
  );
}
