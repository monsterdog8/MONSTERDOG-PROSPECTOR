import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';

type GaitMode = 'WALK' | 'RUN' | 'SHUFFLE';

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gaitModeRef = useRef<GaitMode>('WALK');
  const [activeMode, setActiveMode] = useState<GaitMode>('WALK');

  const [audioOn, setAudioOn] = useState(false);
  const audioOnRef = useRef(false);
  const audioSysRef = useRef({
    initialized: false,
    ctx: null as AudioContext | null,
    humOsc: null as OscillatorNode | null,
    humGain: null as GainNode | null,
    masterGain: null as GainNode | null,
  });

  const toggleAudio = () => {
    const next = !audioOnRef.current;
    audioOnRef.current = next;
    setAudioOn(next);
    
    const aud = audioSysRef.current;
    if (next && !aud.initialized) {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new Ctx();
      const master = ctx.createGain();
      master.gain.value = 0.3;
      master.connect(ctx.destination);
      
      const hum = ctx.createOscillator();
      hum.type = 'triangle';
      hum.frequency.value = 40;
      const humG = ctx.createGain();
      humG.gain.value = 0;
      hum.connect(humG);
      humG.connect(master);
      hum.start();
      
      aud.ctx = ctx;
      aud.humOsc = hum;
      aud.humGain = humG;
      aud.masterGain = master;
      aud.initialized = true;
    }
    
    if (next && aud.ctx?.state === 'suspended') {
      aud.ctx.resume();
    }
  };

  const setGaitMode = (mode: GaitMode) => {
    gaitModeRef.current = mode;
    setActiveMode(mode);
  };


  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    // V3 ENGINE CONSTANTS
    const TAU = Math.PI * 2;
    const EPS = 1e-9;
    const MAX_DT_RAW = 0.25;
    const MAX_DT = 0.05;

    const getGaitParams = (mode: GaitMode) => {
      if (mode === 'RUN') {
        return {
          A_HIP: 0.60, B_HIP: 0.12,
          A_KNEE: 1.10, B_KNEE: 0.20, KNEE_OFFSET: 0.40,
          A_ANKLE: 0.35, B_ANKLE: 0.15, ANKLE_OFFSET: 0.20,
          CADENCE_HZ: 1.8
        };
      } else if (mode === 'SHUFFLE') {
        return {
          A_HIP: 0.15, B_HIP: 0.25,
          A_KNEE: 0.30, B_KNEE: 0.40, KNEE_OFFSET: 1.0,
          A_ANKLE: 0.10, B_ANKLE: 0.20, ANKLE_OFFSET: 0.80,
          CADENCE_HZ: 1.2
        };
      }
      // 'WALK' or default
      return {
        A_HIP: 0.42, B_HIP: 0.08,
        A_KNEE: 0.85, B_KNEE: 0.12, KNEE_OFFSET: 0.55,
        A_ANKLE: 0.24, B_ANKLE: 0.08, ANKLE_OFFSET: 0.40,
        CADENCE_HZ: 0.9
      };
    };

    const NEUTRAL_HIP = 0.0, NEUTRAL_KNEE = 0.10, NEUTRAL_ANKLE = 0.0;
    const HIP_DOMAIN   = [-0.60, 0.60];
    const KNEE_DOMAIN  = [ 0.00, 1.25];
    const ANKLE_DOMAIN = [-0.40, 0.40];

    const L_THIGH_FRAC = 0.22;
    const L_SHIN_FRAC  = 0.22;
    const L_FOOT_FRAC  = 0.06;

    const TARGET_PHASE_OFFSET = Math.PI;

    interface Point { x: number; y: number; }
    interface Ripple { x: number; y: number; r: number; alpha: number; }
    interface TrailSnapshot {
      left: { hip: Point, knee: Point, ankle: Point, foot: Point };
      right: { hip: Point, knee: Point, ankle: Point, foot: Point };
    }
    interface Leg {
      side: string;
      hip: number; knee: number; ankle: number;
      hipPoint: Point; kneePoint: Point; anklePoint: Point; footPoint: Point;
      prevFootPoint: Point | null;
      footVelocity: Point;
      contact: number;
      slipStrikes: number;
      swingMinY: number;
    }

    const makeLeg = (side: string): Leg => ({
      side,
      hip: NEUTRAL_HIP, knee: NEUTRAL_KNEE, ankle: NEUTRAL_ANKLE,
      hipPoint: {x:0,y:0}, kneePoint: {x:0,y:0}, anklePoint: {x:0,y:0}, footPoint: {x:0,y:0},
      prevFootPoint: null, footVelocity: {x:0,y:0}, contact: 1, slipStrikes: 0, swingMinY: Infinity
    });

    const sys = {
      bootTime: null as number | null,
      lastNow: 0,
      elapsedIntegrated: 0,
      validIntervals: 0,
      totalIntervals: 0,
      phiLeft: 0,
      phiRight: Math.PI,
      omega: 0,
      stateName: "BOOT",
      action: "HOLD_DOUBLE_SUPPORT",
      _safeHold: false,
      _safeHoldReason: null as string | null,
      stepCount: 0,
      stepPeriods: [] as number[],
      lastStepStartTime: 0,
      lastStepLengthL: 0,
      lastStepLengthR: 0,
      ledger: [] as any[],
      boostTimer: 0,
      jumpOffset: 0,
      ripples: [] as Ripple[],
      cameraX: 0,
      cameraY: 0,
      baseHipY: 0,
      trails: [] as TrailSnapshot[],
      left: makeLeg("L"),
      right: makeLeg("R"),
      W: 0, H: 0, groundY: 0, hipY: 0, midX: 0, hipDX: 0,
      LT: 0, LS: 0, LF: 0,
      _lastPhiL: 0,
      _lastPhiR: Math.PI,
      gearAngle: 0
    };

    const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
    const finite = (x: number) => Number.isFinite(x);
    const modTau = (a: number) => { const r = a % TAU; return r < 0 ? r + TAU : r; };
    const wrapToPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const safeRatio = (n: number, d: number, fb=0) => (!finite(n)||!finite(d)||Math.abs(d)<EPS) ? fb : n/d;

    const dims = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.floor(w*dpr) || canvas.height !== Math.floor(h*dpr)) {
        canvas.width  = Math.floor(w*dpr);
        canvas.height = Math.floor(h*dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      sys.W = w; sys.H = h;
      sys.groundY = h * 0.75;
      sys.hipY    = h * 0.35;
      sys.baseHipY = h * 0.35;
      sys.midX    = w * 0.5;
      if (sys.cameraX === 0) sys.cameraX = sys.midX;
      if (sys.cameraY === 0) sys.cameraY = sys.baseHipY;
      sys.hipDX   = Math.min(w, h) * 0.055;
      sys.LT = h * L_THIGH_FRAC;
      sys.LS = h * L_SHIN_FRAC;
      sys.LF = h * L_FOOT_FRAC;
    };

    const targetJoints = (phi: number) => {
      const p = getGaitParams(gaitModeRef.current);
      const hip   = p.A_HIP   * Math.sin(phi)              + p.B_HIP   * Math.sin(2*phi);
      const knee  = p.A_KNEE  * Math.max(0, Math.sin(phi + p.KNEE_OFFSET))   + p.B_KNEE  * Math.abs(Math.sin(phi));
      const ankle = p.A_ANKLE * Math.sin(phi + p.ANKLE_OFFSET) + p.B_ANKLE * Math.sin(2*phi);
      return { hip, knee, ankle };
    };

    const forwardKinematics = (leg: Leg, hipX: number) => {
      leg.hipPoint.x = hipX;
      leg.hipPoint.y = sys.hipY;
      const thighAngle = Math.PI/2 + leg.hip;
      leg.kneePoint.x = leg.hipPoint.x + sys.LT * Math.cos(thighAngle);
      leg.kneePoint.y = leg.hipPoint.y + sys.LT * Math.sin(thighAngle);
      const shinAngle = thighAngle - leg.knee;
      leg.anklePoint.x = leg.kneePoint.x + sys.LS * Math.cos(shinAngle);
      leg.anklePoint.y = leg.kneePoint.y + sys.LS * Math.sin(shinAngle);
      const footAngle = shinAngle - Math.PI/2 + leg.ankle;
      leg.footPoint.x = leg.anklePoint.x + sys.LF * Math.cos(footAngle);
      leg.footPoint.y = leg.anklePoint.y + sys.LF * Math.sin(footAngle);
    };

    const updateContactsAndPhase = (leg: Leg, phi: number) => {
      const p = modTau(phi);
      leg.contact = (p >= (3*Math.PI/4) || p <= (Math.PI/4)) ? 1 : 0;
      if (leg.contact === 0) leg.swingMinY = Math.min(leg.swingMinY, leg.footPoint.y);
    };

    const supportFootCorrection = (leg: Leg) => {
      if (leg.contact !== 1) return;
      const dy = leg.footPoint.y - sys.groundY;
      if (Math.abs(dy) > 0.5) {
        leg.hipPoint.y -= dy;
        leg.kneePoint.y -= dy;
        leg.anklePoint.y -= dy;
        leg.footPoint.y -= dy;
      }
    };

    const MathMetricBooster = {
      cfg: { phaseErrorMax: 0.10, symmetryErrorMax: 0.15, timingDriftMax: 0.05, supportSlipMaxRatio: 0.025, gaitWalkThreshold: 0.80, gaitRecalibrateThreshold: 0.55, weights: { phase: 0.30, symmetry: 0.25, slip: 0.25, drift: 0.20 } },
      observe: (m: any) => {
        const normSlip = (v: number, thr: number) => clamp(v / Math.max(thr, EPS), 0, 1);
        const normDrift = (v: number) => clamp(v / Math.max(MathMetricBooster.cfg.timingDriftMax, EPS), 0, 1);
        const penalty = MathMetricBooster.cfg.weights.phase * clamp(m.phaseError, 0, 1) + MathMetricBooster.cfg.weights.symmetry * clamp(m.symmetryError, 0, 1) + MathMetricBooster.cfg.weights.slip * normSlip(m.maxFootSlip, m.supportSlipThreshold) + MathMetricBooster.cfg.weights.drift * normDrift(m.timingDrift);
        const stability = 1 - clamp(penalty, 0, 1);
        return {
          stability,
          suggestion: stability >= MathMetricBooster.cfg.gaitWalkThreshold ? "WALK" : stability >= MathMetricBooster.cfg.gaitRecalibrateThreshold ? "RECALIBRATE_STEP" : "HOLD_DOUBLE_SUPPORT"
        };
      }
    };

    const computeMetrics = (dt: number) => {
      const phaseError = Math.abs(wrapToPi(sys.phiRight - sys.phiLeft - TARGET_PHASE_OFFSET)) / Math.PI;
      const lL = sys.lastStepLengthL, lR = sys.lastStepLengthR;
      const symmetryError = (lL + lR) > EPS ? Math.abs(lL - lR) / Math.max(lL, lR, EPS) : 0;
      const supportSlipThreshold = MathMetricBooster.cfg.supportSlipMaxRatio * sys.W;
      const slipL = (sys.left.contact && sys.left.prevFootPoint) ? Math.abs(sys.left.footPoint.x - sys.left.prevFootPoint.x) / Math.max(dt, EPS) : 0;
      const slipR = (sys.right.contact && sys.right.prevFootPoint) ? Math.abs(sys.right.footPoint.x - sys.right.prevFootPoint.x) / Math.max(dt, EPS) : 0;
      const wallElapsed = (sys.lastNow - (sys.bootTime || 0)) / 1000;
      const timingDrift = Math.abs(wallElapsed - sys.elapsedIntegrated);
      const m = { phaseError, symmetryError, slipL, slipR, maxFootSlip: Math.max(slipL, slipR), supportSlipThreshold, timingDrift };
      const b = MathMetricBooster.observe(m);
      return { ...m, gaitStability: b.stability, boosterSuggestion: b.suggestion };
    };

    const trackSteps = () => {
      const p = modTau(sys.phiLeft);
      if (sys._lastPhiL !== undefined && sys._lastPhiL > TAU - 0.1 && p < 0.1 && sys.stateName === "WALKING") {
        sys.stepCount++;
        const now = sys.elapsedIntegrated;
        const period = now - sys.lastStepStartTime;
        if (period > 0.1) sys.stepPeriods.push(period);
        sys.lastStepStartTime = now;
        sys.lastStepLengthL = Math.abs(sys.left.footPoint.x - (sys.left.prevFootPoint ? sys.left.prevFootPoint.x : sys.left.footPoint.x));
        sys.lastStepLengthR = Math.abs(sys.right.footPoint.x - (sys.right.prevFootPoint ? sys.right.prevFootPoint.x : sys.right.footPoint.x));
      }
      sys._lastPhiL = p;
    };

    const render = (dt: number, m: any) => {
      ctx.clearRect(0, 0, sys.W, sys.H);
      ctx.fillStyle = '#04070b';
      ctx.fillRect(0, 0, sys.W, sys.H);

      ctx.save();
      const panX = (sys.midX - sys.cameraX) * 0.6;
      const panY = (sys.baseHipY - sys.cameraY) * 0.6;
      ctx.translate(panX, panY);

      // Render Interaction Ripples
      for (let i = sys.ripples.length - 1; i >= 0; i--) {
        const rip = sys.ripples[i];
        rip.r += 300 * dt;
        rip.alpha -= 1.5 * dt;
        if (rip.alpha <= 0) {
          sys.ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rip.x, rip.y, rip.r, 0, TAU);
        ctx.strokeStyle = `rgba(89, 233, 255, ${rip.alpha})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Render Exochronos Wheel Anchor
      const wheelR = sys.H * 0.45;
      sys.gearAngle = (sys.gearAngle || 0) + (sys.omega * dt * 0.5);
      
      ctx.save();
      ctx.translate(sys.midX, sys.groundY + wheelR - sys.H*0.01);
      ctx.rotate(-sys.gearAngle);
      
      ctx.strokeStyle = 'rgba(89, 233, 255, 0.15)';
      ctx.lineWidth = 1;
      for(let i=0; i<72; i++) {
         const a = (i/72) * TAU;
         ctx.beginPath();
         ctx.moveTo(Math.cos(a) * wheelR, Math.sin(a) * wheelR);
         ctx.lineTo(Math.cos(a) * (wheelR - 40), Math.sin(a) * (wheelR - 40));
         ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, wheelR, 0, TAU);
      ctx.stroke();
      ctx.restore();

      // Render Grid Floor
      ctx.strokeStyle = 'rgba(89, 233, 255, 0.05)';
      for(let i=0; i<10; i++) {
        ctx.beginPath();
        ctx.moveTo(0, sys.groundY + i*20);
        ctx.lineTo(sys.W, sys.groundY + i*20);
        ctx.stroke();
      }

      // Render Kinetic Trails
      sys.trails.forEach((snap, i) => {
        const alpha = (i / sys.trails.length) * 0.35; // Fades out for older frames (index 0 is oldest)
        const drawGhost = (legSnap: any, color: string) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(2, sys.H * 0.008);
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.moveTo(legSnap.hip.x, legSnap.hip.y);
          ctx.lineTo(legSnap.knee.x, legSnap.knee.y);
          ctx.lineTo(legSnap.ankle.x, legSnap.ankle.y);
          ctx.lineTo(legSnap.foot.x, legSnap.foot.y);
          ctx.stroke();
        };
        // Right is background (darker)
        drawGhost(snap.right, '#1e3a8a'); 
        // Left is foreground (brighter)
        drawGhost(snap.left, '#0e7490');  
      });
      ctx.globalAlpha = 1.0; // reset for main legs

      // Draw Legs
      const drawLeg = (leg: Leg, mainColor: string, glow: string) => {
        ctx.strokeStyle = mainColor;
        ctx.shadowColor = glow;
        ctx.shadowBlur = 15;
        ctx.lineWidth = Math.max(5, sys.H * 0.018);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(leg.hipPoint.x, leg.hipPoint.y);
        ctx.lineTo(leg.kneePoint.x, leg.kneePoint.y);
        ctx.lineTo(leg.anklePoint.x, leg.anklePoint.y);
        ctx.lineTo(leg.footPoint.x, leg.footPoint.y);
        ctx.stroke();
        ctx.shadowBlur = 0;
        
        ctx.fillStyle = '#fff';
        [leg.hipPoint, leg.kneePoint, leg.anklePoint, leg.footPoint].forEach(pt => {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, ctx.lineWidth * 0.5, 0, TAU);
          ctx.fill();
        });
      };

      // Right is background (darker/cooler)
      drawLeg(sys.right, '#3b82f6', '#1d4ed8'); 
      // Left is foreground (brighter/cyan)
      drawLeg(sys.left, '#22d3ee', '#0891b2'); 

      ctx.restore();

      // HUD rendering (native, raw text)
      ctx.fillStyle = '#59e9ff';
      ctx.font = 'bold 16px monospace';
      ctx.fillText('MONSTERBOY BIPEDAL ENGINE Ω∞', 30, 40);
      ctx.font = '12px monospace';
      ctx.fillStyle = '#8fa5b8';
      ctx.fillText('TEMPORAL ANCHOR · LOCAL_REALTIME_BIPEDAL_ANIMATION', 30, 60);
      
      ctx.fillText(`STATE     : ${sys.stateName}`, 30, 100);
      ctx.fillText(`OMEGA     : ${sys.omega.toFixed(4)} rad/s`, 30, 120);
      ctx.fillText(`PHASE_L   : ${sys.phiLeft.toFixed(4)}`, 30, 140);
      ctx.fillText(`PHASE_R   : ${sys.phiRight.toFixed(4)}`, 30, 160);
      ctx.fillText(`STABILITY : ${m.gaitStability.toFixed(4)}`, 30, 180);
      ctx.fillText(`SLIP_L    : ${m.slipL.toFixed(4)}`, 30, 200);
      ctx.fillText(`SLIP_R    : ${m.slipR.toFixed(4)}`, 30, 220);
      ctx.fillText(`STEP_COUNT: ${sys.stepCount}`, 30, 240);

      // Draw Ledger tail on right
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(143, 165, 184, 0.4)';
      ctx.font = '10px monospace';
      sys.ledger.slice(-30).forEach((entry, i) => {
        ctx.fillText(
          `TS:${entry.ts.toFixed(3)} | dt:${entry.dt.toFixed(3)} | STAB:${entry.stab.toFixed(3)} | ACT:${entry.action}`,
          sys.W - 30, sys.H - 40 - i * 14
        );
      });
      ctx.textAlign = 'left';
    };

    const playTick = (mode: string, omega: number, isLeft: boolean) => {
      const aud = audioSysRef.current;
      if (!aud.initialized || !audioOnRef.current || !aud.ctx || !aud.masterGain) return;
      const ctx = aud.ctx;
      
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      
      let baseFreq = mode === 'RUN' ? 600 : mode === 'SHUFFLE' ? 150 : 300;
      if (!isLeft) baseFreq *= 0.75; 
      baseFreq += (omega * 15);
      
      osc.type = mode === 'SHUFFLE' ? 'square' : 'sine';
      osc.frequency.setValueAtTime(baseFreq, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.1, ctx.currentTime + 0.05);
      
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.05);
      
      osc.connect(gain);
      gain.connect(aud.masterGain);
      osc.start();
      osc.stop(ctx.currentTime + 0.1);
    };

    const playBoost = () => {
      const aud = audioSysRef.current;
      if (!aud.initialized || !audioOnRef.current || !aud.ctx || !aud.masterGain) return;
      const ctx = aud.ctx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(100, ctx.currentTime);
      osc.frequency.linearRampToValueAtTime(600, ctx.currentTime + 0.2);
      osc.frequency.exponentialRampToValueAtTime(40, ctx.currentTime + 0.8);
      
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(0.0, ctx.currentTime + 0.8);
      
      osc.connect(gain);
      gain.connect(aud.masterGain);
      osc.start();
      osc.stop(ctx.currentTime + 0.8);
    };

    let raf: number;
    const frame = (now: number) => {
      if (sys.bootTime === null) { sys.bootTime = now; sys.lastNow = now; }
      const dtRaw = (now - sys.lastNow) / 1000;
      sys.totalIntervals++;
      let dt = MAX_DT;
      if (dtRaw > 0 && dtRaw <= MAX_DT_RAW) {
        dt = clamp(dtRaw, 0, MAX_DT);
        sys.validIntervals++;
      }

      dims();

      if (sys.boostTimer > 0) {
        sys.boostTimer -= dt;
        if (sys.boostTimer <= 0) sys.boostTimer = 0;
      }

      if (sys.boostTimer > 0) {
         const progress = sys.boostTimer / 0.8;
         sys.jumpOffset = Math.sin(progress * Math.PI) * (sys.H * 0.15);
      } else {
         sys.jumpOffset = 0;
      }
      
      sys.hipY -= sys.jumpOffset;

      let omegaScaleTarget = sys.stateName === "WALKING" ? 1.0 : sys.stateName === "RECALIBRATE" ? 0.85 : 0.0;
      if (sys.boostTimer > 0) {
        omegaScaleTarget = 3.0; // Boost speed significantly
      }
      const pGait = getGaitParams(gaitModeRef.current);
      const omegaGoal = (TAU * pGait.CADENCE_HZ) * omegaScaleTarget;
      sys.omega += (omegaGoal - sys.omega) * clamp(dt * 4.0, 0, 1);

      sys.phiLeft  = modTau(sys.phiLeft  + sys.omega * dt);
      sys.phiRight = modTau(sys.phiRight + sys.omega * dt);
      sys.elapsedIntegrated += dt;

      const tL = targetJoints(sys.phiLeft);
      const tR = targetJoints(sys.phiRight);
      sys.left.hip  = clamp(tL.hip,  HIP_DOMAIN[0], HIP_DOMAIN[1]);
      sys.left.knee = clamp(tL.knee, KNEE_DOMAIN[0], KNEE_DOMAIN[1]);
      sys.left.ankle= clamp(tL.ankle, ANKLE_DOMAIN[0], ANKLE_DOMAIN[1]);
      sys.right.hip  = clamp(tR.hip,  HIP_DOMAIN[0], HIP_DOMAIN[1]);
      sys.right.knee = clamp(tR.knee, KNEE_DOMAIN[0], KNEE_DOMAIN[1]);
      sys.right.ankle= clamp(tR.ankle, ANKLE_DOMAIN[0], ANKLE_DOMAIN[1]);

      forwardKinematics(sys.left,  sys.midX - sys.hipDX);
      forwardKinematics(sys.right, sys.midX + sys.hipDX);

      updateContactsAndPhase(sys.left,  sys.phiLeft);
      updateContactsAndPhase(sys.right, sys.phiRight);
      supportFootCorrection(sys.left);
      supportFootCorrection(sys.right);

      if (sys.left.prevFootPoint) {
        sys.left.footVelocity.x = (sys.left.footPoint.x - sys.left.prevFootPoint.x) / Math.max(dt, EPS);
        sys.left.footVelocity.y = (sys.left.footPoint.y - sys.left.prevFootPoint.y) / Math.max(dt, EPS);
      }
      if (sys.right.prevFootPoint) {
        sys.right.footVelocity.x = (sys.right.footPoint.x - sys.right.prevFootPoint.x) / Math.max(dt, EPS);
        sys.right.footVelocity.y = (sys.right.footPoint.y - sys.right.prevFootPoint.y) / Math.max(dt, EPS);
      }

      const targetCogX = (sys.left.hipPoint.x + sys.right.hipPoint.x) / 2;
      const targetCogY = (sys.left.hipPoint.y + sys.right.hipPoint.y) / 2;
      sys.cameraX += (targetCogX - sys.cameraX) * clamp(dt * 4.0, 0, 1);
      sys.cameraY += (targetCogY - sys.cameraY) * clamp(dt * 4.0, 0, 1);

      sys.trails.push({
        left: {
          hip: { ...sys.left.hipPoint },
          knee: { ...sys.left.kneePoint },
          ankle: { ...sys.left.anklePoint },
          foot: { ...sys.left.footPoint }
        },
        right: {
          hip: { ...sys.right.hipPoint },
          knee: { ...sys.right.kneePoint },
          ankle: { ...sys.right.anklePoint },
          foot: { ...sys.right.footPoint }
        }
      });
      if (sys.trails.length > 24) {
        sys.trails.shift();
      }

      const m = computeMetrics(dt);

      const elapsed = sys.elapsedIntegrated;
      if (sys.stateName === "BOOT") {
        sys.stateName = "CALIBRATING";
        sys.action = "HOLD_DOUBLE_SUPPORT";
      } else if (sys.stateName === "CALIBRATING") {
        if (elapsed > 0.45) { sys.stateName = "DOUBLE_SUPPORT"; sys.action = "HOLD_DOUBLE_SUPPORT"; }
      } else if (sys.stateName === "DOUBLE_SUPPORT") {
        if (elapsed > 0.85) { sys.stateName = "WALKING"; }
      } else {
        if (m.boosterSuggestion === "WALK") {
          sys.stateName = "WALKING";
          sys.action = (modTau(sys.phiLeft) < Math.PI) ? "STEP_LEFT" : "STEP_RIGHT";
        } else if (m.boosterSuggestion === "RECALIBRATE_STEP") {
          sys.stateName = "RECALIBRATE";
          sys.action = "RECALIBRATE_STEP";
        } else {
          sys.stateName = "HOLD";
          sys.action = "HOLD_DOUBLE_SUPPORT";
        }
      }

      if (sys.boostTimer > 0) {
        sys.action = "THERMODYNAMIC_JUMP_BOOST";
      }

      const pL = modTau(sys.phiLeft);
      const pR = modTau(sys.phiRight);
      
      const aud = audioSysRef.current;
      if (aud.initialized && audioOnRef.current && aud.ctx && aud.humOsc && aud.humGain) {
        let targetFreq = 40;
        if (gaitModeRef.current === 'RUN') targetFreq = 70;
        if (gaitModeRef.current === 'SHUFFLE') targetFreq = 25;
        targetFreq += sys.omega * 4;
        
        aud.humOsc.frequency.setTargetAtTime(targetFreq, aud.ctx.currentTime, 0.1);
        const targetVol = clamp(sys.omega / 12, 0, 0.4);
        aud.humGain.gain.setTargetAtTime(targetVol, aud.ctx.currentTime, 0.1);
      } else if (aud.initialized && aud.ctx && aud.humGain) {
        aud.humGain.gain.setTargetAtTime(0, aud.ctx.currentTime, 0.1);
      }

      const strike = Math.PI;
      if (sys._lastPhiL < strike && pL >= strike) {
        playTick(gaitModeRef.current, sys.omega, true);
      }
      if (sys._lastPhiR < strike && pR >= strike) {
        playTick(gaitModeRef.current, sys.omega, false);
      }
      sys._lastPhiL = pL;
      sys._lastPhiR = pR;

      trackSteps();
      
      sys.ledger.push({
        ts: now / 1000,
        dt,
        phase_left: sys.phiLeft,
        stab: m.gaitStability,
        action: sys.action
      });
      if (sys.ledger.length > 30) sys.ledger.shift();

      render(dt, m);

      sys.left.prevFootPoint  = { x: sys.left.footPoint.x,  y: sys.left.footPoint.y };
      sys.right.prevFootPoint = { x: sys.right.footPoint.x, y: sys.right.footPoint.y };
      if (sys.left.contact  === 1) sys.left.swingMinY  = sys.left.footPoint.y;
      if (sys.right.contact === 1) sys.right.swingMinY = sys.right.footPoint.y;

      sys.lastNow = now;
      raf = requestAnimationFrame(frame);
    };
    
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      let clientX = 0, clientY = 0;
      if ('touches' in e) {
        clientX = e.touches[0].clientX;
        clientY = e.touches[0].clientY;
      } else {
        clientX = (e as MouseEvent).clientX;
        clientY = (e as MouseEvent).clientY;
      }
      
      const panX = (sys.midX - sys.cameraX) * 0.6;
      const panY = (sys.baseHipY - sys.cameraY) * 0.6;
      
      if (audioOnRef.current) playBoost();
      
      sys.boostTimer = 0.8;
      sys.ripples.push({ x: clientX - panX, y: clientY - panY, r: 10, alpha: 1.0 });
      
      sys.ledger.push({
        ts: performance.now() / 1000,
        dt: 0,
        phase_left: sys.phiLeft,
        stab: 1.0,
        action: "USER_INTERACTION_PULSE"
      });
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
      
      {/* Audio Toggle UI */}
      <button
        onClick={toggleAudio}
        className={`absolute top-6 right-6 p-4 rounded-full border shadow-[0_0_20px_rgba(89,233,255,0.05)] backdrop-blur-sm z-20 transition-all duration-300 ${
          audioOn 
            ? 'bg-cyan-950/50 border-cyan-500/50 text-cyan-300' 
            : 'bg-[#0a1118]/80 border-slate-800 text-slate-500 hover:text-cyan-600'
        }`}
      >
        {audioOn ? <Volume2 size={24} /> : <VolumeX size={24} />}
      </button>

      {/* Gait Controller UI */}
      <div className="absolute bottom-8 left-1/2 -translate-x-1/2 flex space-x-4 bg-[#0a1118] p-2 rounded-2xl border border-cyan-900/30 shadow-[0_0_30px_rgba(89,233,255,0.05)] backdrop-blur-sm z-10">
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
