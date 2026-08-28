export type Vector3 = [number, number, number];

export type AttractorConfig = {
  name: string;
  dt: number;
  params: Record<string, number>;
  compute: (x: number, y: number, z: number, params: Record<string, number>) => Vector3;
  initial: Vector3;
  color: string;
};

export const ATTRACTORS: Record<string, AttractorConfig> = {
  lorenz: {
    name: 'Lorenz',
    dt: 0.01,
    params: { sigma: 10, rho: 28, beta: 8 / 3 },
    initial: [0.1, 0, 0],
    color: '#38bdf8', // Cyan
    compute: (x, y, z, { sigma, rho, beta }) => [
      sigma * (y - x),
      x * (rho - z) - y,
      x * y - beta * z
    ]
  },
  rossler: {
    name: 'Rössler',
    dt: 0.02,
    params: { a: 0.2, b: 0.2, c: 5.7 },
    initial: [0.1, 0, 0],
    color: '#f43f5e', // Rose
    compute: (x, y, z, { a, b, c }) => [
      -y - z,
      x + a * y,
      b + z * (x - c)
    ]
  },
  chen: {
    name: 'Chen',
    dt: 0.005,
    params: { a: 35, b: 3, c: 28 },
    initial: [-0.1, 0.5, -0.6],
    color: '#a3e635', // Lime
    compute: (x, y, z, { a, b, c }) => [
      a * (y - x),
      (c - a) * x - x * z + c * y,
      x * y - b * z
    ]
  }
};

// 4th order Runge-Kutta integrator
export function rk4(
  [x, y, z]: Vector3,
  dt: number,
  params: Record<string, number>,
  compute: AttractorConfig['compute']
): Vector3 {
  const [k1x, k1y, k1z] = compute(x, y, z, params);
  
  const [k2x, k2y, k2z] = compute(
    x + 0.5 * dt * k1x,
    y + 0.5 * dt * k1y,
    z + 0.5 * dt * k1z,
    params
  );
  
  const [k3x, k3y, k3z] = compute(
    x + 0.5 * dt * k2x,
    y + 0.5 * dt * k2y,
    z + 0.5 * dt * k2z,
    params
  );
  
  const [k4x, k4y, k4z] = compute(
    x + dt * k3x,
    y + dt * k3y,
    z + dt * k3z,
    params
  );

  return [
    x + (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x),
    y + (dt / 6) * (k1y + 2 * k2y + 2 * k3y + k4y),
    z + (dt / 6) * (k1z + 2 * k2z + 2 * k3z + k4z)
  ];
}
