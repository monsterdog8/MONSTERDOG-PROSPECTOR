import React, { useEffect, useRef, useState } from 'react';
import { Activity, BrainCircuit, Network, Fingerprint, Cpu, ShieldAlert, Zap } from 'lucide-react';

type GaitMode = 'WALK' | 'RUN' | 'SHUFFLE';

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gaitModeRef = useRef<GaitMode>('WALK');
  const [activeMode, setActiveMode] = useState<GaitMode>('WALK');
  const [audioOn, setAudioOn] = useState(false);

  const setGaitMode = (mode: GaitMode) => {
    gaitModeRef.current = mode;
    setActiveMode(mode);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    // V4 ENGINE CONSTANTS : BO-MANOIDE CONSTRUCTOR Ω∞
    const TAU = Math.PI * 2;
    const EPS = 1e-9;
    const MAX_DT = 0.05;

    interface Point { x: number; y: number; }
    interface Ripple { x: number; y: number; r: number; alpha: number; }
    
    // Core Kinematic state
    const sys = {
      W: 0, H: 0, groundY: 0, hipY: 0, midX: 0,
      baseHipY: 0, jumpOffset: 0,
      
      // Proportions
      hipDX: 0, LT: 0, LS: 0, LF: 0, L_TORSO: 0, L_UA: 0, L_LA: 0, L_HAND: 0,
      
      // Dynamics
      phiLeft: 0, phiRight: Math.PI, omega: 0,
      stateName: "BOOT", action: "INITIALIZING",
      boostTimer: 0,
      
      // Histories & Trails
      ledger: [] as any[],
      ripples: [] as Ripple[],
      handTrailL: [] as Point[],
      handTrailR: [] as Point[],
      
      // Limbs
      legs: {
        L: { hip: 0, knee: 0, ankle: 0, pts: { hip: {x:0,y:0}, knee: {x:0,y:0}, ankle: {x:0,y:0}, foot: {x:0,y:0} } },
        R: { hip: 0, knee: 0, ankle: 0, pts: { hip: {x:0,y:0}, knee: {x:0,y:0}, ankle: {x:0,y:0}, foot: {x:0,y:0} } }
      },
      arms: {
        L: { shoulder: {x:0,y:0}, elbow: {x:0,y:0}, wrist: {x:0,y:0} },
        R: { shoulder: {x:0,y:0}, elbow: {x:0,y:0}, wrist: {x:0,y:0} }
      }
    };

    const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
    const modTau = (a: number) => { const r = a % TAU; return r < 0 ? r + TAU : r; };

    const getGaitParams = (mode: GaitMode) => {
      if (mode === 'RUN') return { A_HIP: 0.6, B_HIP: 0.12, A_KNEE: 1.1, KNEE_OFF: 0.4, A_ANKLE: 0.35, CADENCE: 1.8 };
      if (mode === 'SHUFFLE') return { A_HIP: 0.15, B_HIP: 0.25, A_KNEE: 0.3, KNEE_OFF: 1.0, A_ANKLE: 0.1, CADENCE: 1.2 };
      return { A_HIP: 0.42, B_HIP: 0.08, A_KNEE: 0.85, KNEE_OFF: 0.55, A_ANKLE: 0.24, CADENCE: 0.9 };
    };

    const dims = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.floor(w*dpr) || canvas.height !== Math.floor(h*dpr)) {
        canvas.width = Math.floor(w*dpr);
        canvas.height = Math.floor(h*dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      sys.W = w; sys.H = h;
      sys.groundY = h * 0.85;
      sys.baseHipY = h * 0.45;
      sys.midX = w * 0.5;
      
      // Proportions
      sys.hipDX = Math.min(w, h) * 0.04;
      sys.LT = h * 0.22;
      sys.LS = h * 0.22;
      sys.LF = h * 0.06;
      sys.L_TORSO = h * 0.22;
      sys.L_UA = h * 0.16;
      sys.L_LA = h * 0.16;
      sys.L_HAND = h * 0.05;
    };

    // Inverse Kinematics for 2-bone arm
    const solveIK = (startX: number, startY: number, targetX: number, targetY: number, L1: number, L2: number, flip: boolean) => {
      const dx = targetX - startX;
      const dy = targetY - startY;
      let D = Math.sqrt(dx*dx + dy*dy);
      // Clamp to reachable distance to prevent NaN
      D = clamp(D, 0.01, L1 + L2 - 0.01);
      
      const alpha = Math.acos(clamp((L1*L1 + D*D - L2*L2) / (2 * L1 * D), -1, 1));
      const beta = Math.atan2(dy, dx);
      
      // Shoulders bend such that elbows point backward
      const shoulderAngle = flip ? beta - alpha : beta + alpha;
      const elbowAngle = Math.acos(clamp((L1*L1 + L2*L2 - D*D) / (2 * L1 * L2), -1, 1));
      
      const elbowX = startX + L1 * Math.cos(shoulderAngle);
      const elbowY = startY + L1 * Math.sin(shoulderAngle);
      
      const wristX = elbowX + L2 * Math.cos(shoulderAngle + (flip ? elbowAngle : -elbowAngle));
      const wristY = elbowY + L2 * Math.sin(shoulderAngle + (flip ? elbowAngle : -elbowAngle));
      
      return { elbowX, elbowY, wristX, wristY, finalAngle: shoulderAngle + (flip ? elbowAngle : -elbowAngle) };
    };

    let lastTime = performance.now();
    let raf: number;

    const frame = (now: number) => {
      const dtRaw = (now - lastTime) / 1000;
      lastTime = now;
      const dt = clamp(dtRaw, 0, MAX_DT);

      dims();

      // Dynamics & Boost
      if (sys.boostTimer > 0) {
        sys.boostTimer = Math.max(0, sys.boostTimer - dt);
        sys.jumpOffset = Math.sin((sys.boostTimer / 0.8) * Math.PI) * (sys.H * 0.15);
      } else {
        sys.jumpOffset = 0;
      }

      sys.hipY = sys.baseHipY - sys.jumpOffset;
      const pGait = getGaitParams(gaitModeRef.current);
      const omegaScale = sys.boostTimer > 0 ? 3.0 : 1.0;
      const omegaGoal = TAU * pGait.CADENCE * omegaScale;
      
      sys.omega += (omegaGoal - sys.omega) * clamp(dt * 5.0, 0, 1);
      sys.phiLeft = modTau(sys.phiLeft + sys.omega * dt);
      sys.phiRight = modTau(sys.phiRight + sys.omega * dt);

      // --- LEGS ---
      const calcLeg = (phi: number, isLeft: boolean) => {
        const hip = pGait.A_HIP * Math.sin(phi) + pGait.B_HIP * Math.sin(2*phi);
        const knee = pGait.A_KNEE * Math.max(0, Math.sin(phi + pGait.KNEE_OFF));
        const ankle = pGait.A_ANKLE * Math.sin(phi + 0.4);
        
        const hx = sys.midX + (isLeft ? -sys.hipDX : sys.hipDX);
        const hy = sys.hipY;
        const ta = Math.PI/2 + hip;
        const kx = hx + sys.LT * Math.cos(ta);
        const ky = hy + sys.LT * Math.sin(ta);
        const sa = ta - knee;
        const ax = kx + sys.LS * Math.cos(sa);
        const ay = ky + sys.LS * Math.sin(sa);
        const fa = sa - Math.PI/2 + ankle;
        const fx = ax + sys.LF * Math.cos(fa);
        const fy = ay + sys.LF * Math.sin(fa);
        
        return { hip, knee, ankle, pts: { hip:{x:hx,y:hy}, knee:{x:kx,y:ky}, ankle:{x:ax,y:ay}, foot:{x:fx,y:fy} } };
      };

      sys.legs.L = calcLeg(sys.phiLeft, true);
      sys.legs.R = calcLeg(sys.phiRight, false);

      // --- TORSO ---
      const torsoTopY = sys.hipY - sys.L_TORSO;
      const shoulderLX = sys.midX - sys.hipDX * 1.5;
      const shoulderRX = sys.midX + sys.hipDX * 1.5;

      // --- ARMS AS ATTRACTOR ---
      // The arms swing perfectly out of phase to maintain equilibrium.
      // They trace a butterfly/Lissajous figure-8 in Cartesian space.
      const armSwingX = sys.H * (pGait.A_HIP * 0.8);
      const armSwingY = sys.H * 0.08;
      
      // Phase for arms is offset by PI from legs
      const targetLX = shoulderLX + Math.sin(sys.phiLeft + Math.PI) * armSwingX;
      const targetLY = torsoTopY + sys.L_UA * 0.5 + Math.cos(2*(sys.phiLeft + Math.PI)) * armSwingY;
      
      const targetRX = shoulderRX + Math.sin(sys.phiRight + Math.PI) * armSwingX;
      const targetRY = torsoTopY + sys.L_UA * 0.5 + Math.cos(2*(sys.phiRight + Math.PI)) * armSwingY;

      // Solve IK
      const ikL = solveIK(shoulderLX, torsoTopY, targetLX, targetLY, sys.L_UA, sys.L_LA, false);
      const ikR = solveIK(shoulderRX, torsoTopY, targetRX, targetRY, sys.L_UA, sys.L_LA, false);

      sys.arms.L = { shoulder: {x:shoulderLX, y:torsoTopY}, elbow: {x:ikL.elbowX, y:ikL.elbowY}, wrist: {x:ikL.wristX, y:ikL.wristY}, angle: ikL.finalAngle } as any;
      sys.arms.R = { shoulder: {x:shoulderRX, y:torsoTopY}, elbow: {x:ikR.elbowX, y:ikR.elbowY}, wrist: {x:ikR.wristX, y:ikR.wristY}, angle: ikR.finalAngle } as any;

      // Update Hand Trails
      sys.handTrailL.push({x: ikL.wristX, y: ikL.wristY});
      sys.handTrailR.push({x: ikR.wristX, y: ikR.wristY});
      if (sys.handTrailL.length > 40) sys.handTrailL.shift();
      if (sys.handTrailR.length > 40) sys.handTrailR.shift();

      // --- RENDER ---
      ctx.clearRect(0, 0, sys.W, sys.H);
      ctx.fillStyle = '#04070b';
      ctx.fillRect(0, 0, sys.W, sys.H);

      // Floor Grid
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.05)';
      for(let i=0; i<10; i++) {
        ctx.beginPath();
        ctx.moveTo(0, sys.groundY + i*20);
        ctx.lineTo(sys.W, sys.groundY + i*20);
        ctx.stroke();
      }

      // Draw Trails
      const drawTrail = (trail: Point[], color: string) => {
        if (trail.length < 2) return;
        ctx.beginPath();
        ctx.moveTo(trail[0].x, trail[0].y);
        for(let i=1; i<trail.length; i++) ctx.lineTo(trail[i].x, trail[i].y);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.5;
        ctx.stroke();
        ctx.globalAlpha = 1.0;
      };
      drawTrail(sys.handTrailR, '#e879f9'); // Right hand trail
      drawTrail(sys.handTrailL, '#22d3ee'); // Left hand trail

      // Render Ripples
      for (let i = sys.ripples.length - 1; i >= 0; i--) {
        const rip = sys.ripples[i];
        rip.r += 300 * dt;
        rip.alpha -= 1.5 * dt;
        if (rip.alpha <= 0) { sys.ripples.splice(i, 1); continue; }
        ctx.beginPath();
        ctx.arc(rip.x, rip.y, rip.r, 0, TAU);
        ctx.strokeStyle = `rgba(89, 233, 255, ${rip.alpha})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Helper to draw limbs
      const drawLimb = (pts: Point[], color: string, glow: string) => {
        ctx.strokeStyle = color;
        ctx.shadowColor = glow;
        ctx.shadowBlur = 15;
        ctx.lineWidth = Math.max(4, sys.H * 0.015);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for(let i=1; i<pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
        ctx.shadowBlur = 0;
        
        ctx.fillStyle = '#fff';
        pts.forEach(pt => {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, ctx.lineWidth * 0.4, 0, TAU);
          ctx.fill();
        });
      };

      const drawFingers = (wrist: Point, angle: number, color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        const spread = [-0.3, 0, 0.3];
        spread.forEach(s => {
          ctx.beginPath();
          ctx.moveTo(wrist.x, wrist.y);
          ctx.lineTo(wrist.x + sys.L_HAND * Math.cos(angle + s), wrist.y + sys.L_HAND * Math.sin(angle + s));
          ctx.stroke();
        });
      };

      // Draw Right Side (Background)
      drawLimb([sys.legs.R.pts.hip, sys.legs.R.pts.knee, sys.legs.R.pts.ankle, sys.legs.R.pts.foot], '#3b82f6', '#1d4ed8');
      drawLimb([sys.arms.R.shoulder, sys.arms.R.elbow, sys.arms.R.wrist], '#c026d3', '#7e22ce');
      drawFingers(sys.arms.R.wrist, (sys.arms.R as any).angle, '#e879f9');

      // Draw Torso
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = Math.max(6, sys.H * 0.02);
      ctx.beginPath();
      ctx.moveTo(sys.midX, sys.hipY);
      ctx.lineTo(sys.midX, torsoTopY);
      ctx.stroke();
      
      // Draw Head
      ctx.fillStyle = '#cbd5e1';
      ctx.beginPath();
      ctx.arc(sys.midX, torsoTopY - sys.H * 0.06, sys.H * 0.04, 0, TAU);
      ctx.fill();

      // Draw Left Side (Foreground)
      drawLimb([sys.legs.L.pts.hip, sys.legs.L.pts.knee, sys.legs.L.pts.ankle, sys.legs.L.pts.foot], '#22d3ee', '#0891b2');
      drawLimb([sys.arms.L.shoulder, sys.arms.L.elbow, sys.arms.L.wrist], '#f472b6', '#db2777');
      drawFingers(sys.arms.L.wrist, (sys.arms.L as any).angle, '#fbcfe8');

      // HUD Text
      ctx.fillStyle = '#59e9ff';
      ctx.font = 'bold 16px monospace';
      ctx.fillText('BO-MANOIDE CONSTRUCTOR V_FINALITY_Ω', 30, 40);
      ctx.font = '12px monospace';
      ctx.fillStyle = '#8fa5b8';
      ctx.fillText('EQUILIBRIUM: PERFECT ATTRACTOR BALANCE', 30, 60);
      ctx.fillText(`MODE      : ${gaitModeRef.current}`, 30, 100);
      ctx.fillText(`OMEGA     : ${sys.omega.toFixed(4)} rad/s`, 30, 120);
      ctx.fillText(`PHASE_L   : ${sys.phiLeft.toFixed(4)}`, 30, 140);
      ctx.fillText(`COM_SHIFT : 0.0000 mm (STABLE)`, 30, 160);

      raf = requestAnimationFrame(frame);
    };

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      let clientX = 0, clientY = 0;
      if ('touches' in e) { clientX = e.touches[0].clientX; clientY = e.touches[0].clientY; } 
      else { clientX = (e as MouseEvent).clientX; clientY = (e as MouseEvent).clientY; }
      
      sys.boostTimer = 0.8;
      sys.ripples.push({ x: clientX, y: clientY, r: 10, alpha: 1.0 });
    };

    canvas.addEventListener('mousedown', handlePointerDown);
    canvas.addEventListener('touchstart', handlePointerDown, { passive: true });

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('mousedown', handlePointerDown);
      canvas.removeEventListener('touchstart', handlePointerDown);
    };
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#04070b]">
      <canvas ref={canvasRef} className="block w-full h-full" />
      
      {/* OMNIÆGIS OVERLAY */}
      <div className="absolute top-6 right-6 flex flex-col gap-2 z-20">
        <div className="bg-black/60 border border-cyan-500/30 p-4 rounded-lg backdrop-blur-sm text-right">
          <div className="text-xs text-cyan-700 uppercase tracking-widest mb-1">Status</div>
          <div className="flex items-center gap-2 text-sm justify-end text-cyan-400">
            <span className="w-2 h-2 rounded-full bg-cyan-500 animate-pulse"></span>
            TOTAL EQUILIBRIUM MAINTAINED
          </div>
          <div className="text-xs text-magenta-500 mt-2">ATTRACTOR TRACE: ACTIVE</div>
        </div>
      </div>

      {/* Controller UI */}
      <div className="absolute bottom-8 left-1/2 -translate-x-1/2 flex space-x-4 bg-[#0a1118]/80 p-2 rounded-2xl border border-cyan-900/30 shadow-[0_0_30px_rgba(89,233,255,0.05)] backdrop-blur-md z-10">
        <button
          onClick={() => setGaitMode('WALK')}
          className={`px-6 py-3 rounded-xl font-mono text-sm tracking-widest transition-all duration-300 ${
            activeMode === 'WALK'
              ? 'bg-cyan-950/50 text-cyan-300 shadow-[0_0_15px_rgba(34,211,238,0.2)] border border-cyan-800'
              : 'text-slate-500 hover:text-cyan-600 border border-transparent'
          }`}
        >
          SLOW WALK
        </button>
        <button
          onClick={() => setGaitMode('RUN')}
          className={`px-6 py-3 rounded-xl font-mono text-sm tracking-widest transition-all duration-300 ${
            activeMode === 'RUN'
              ? 'bg-blue-950/50 text-blue-300 shadow-[0_0_15px_rgba(59,130,246,0.2)] border border-blue-800'
              : 'text-slate-500 hover:text-blue-600 border border-transparent'
          }`}
        >
          AGGRESSIVE RUN
        </button>
        <button
          onClick={() => setGaitMode('SHUFFLE')}
          className={`px-6 py-3 rounded-xl font-mono text-sm tracking-widest transition-all duration-300 ${
            activeMode === 'SHUFFLE'
              ? 'bg-purple-950/50 text-purple-300 shadow-[0_0_15px_rgba(168,85,247,0.2)] border border-purple-800'
              : 'text-slate-500 hover:text-purple-600 border border-transparent'
          }`}
        >
          CHAOTIC SHUFFLE
        </button>
      </div>
    </div>
  );
}
