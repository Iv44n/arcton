/**
 * The hero's scene: a beam along the x axis crossing one lens per step of the
 * app, drawn in a single fragment shader. Everything adds light, so nothing
 * has to be sorted.
 */
export const LENSES = [-5.6, -3.2, -0.8, 1.6, 4];
/** Where the beam starts, out of view. */
export const SOURCE = -24;

export const vertexShader = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0., 1.); }
`;

export const fragmentShader = `
precision highp float;

uniform vec2 size;
uniform vec2 center;
uniform float focal;
uniform float time;
uniform vec3 eye;
uniform vec3 right;
uniform vec3 up;
uniform vec3 forward;
uniform float lens[${LENSES.length}];
uniform float lit[${LENSES.length}];
uniform float head;
uniform float arrived;
uniform float rejected;

const vec3 GOLD = vec3(1., .58, .2);
const vec3 PEARL = vec3(.86, .8, .72);
const vec3 AQUA = vec3(.16, .9, .72);
const vec3 EMBER = vec3(1., .1, .055);

// The light changes as it goes through the code.
vec3 tintAt(float x) {
  float k = clamp((x - lens[0]) / (lens[${LENSES.length - 1}] - lens[0]), 0., 1.);
  return k < .5 ? mix(GOLD, PEARL, k * 2.) : mix(PEARL, AQUA, k * 2. - 1.);
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 screen = (gl_FragCoord.xy - center) / focal;
  vec3 ray = normalize(forward + right * screen.x + up * screen.y);
  float pixel = 1. / focal;
  vec3 light = vec3(0.);
  vec3 hot = mix(AQUA, EMBER, rejected);

  for (int i = 0; i < ${LENSES.length}; i++) {
    float t = (lens[i] - eye.x) / ray.x;
    if (t <= 0.) continue;
    vec3 p = eye + ray * t;
    float r = length(p.yz);
    if (r > 1.6) continue;

    float footprint = pixel * t / max(abs(ray.x), .12);
    float soft = max(footprint, .004);
    float inside = 1. - smoothstep(1. - soft, 1. + soft, r);
    float angle = atan(p.z, p.y);
    float glint = .35 + .65 * pow(.5 + .5 * cos(angle - .9), 3.);
    float rim = exp(-pow((r - 1.) / (soft * 1.1), 2.));
    float bevel = exp(-pow((r - .955) / (soft * 1.4), 2.)) * .35;
    float last = step(head - .01, lens[i]) * arrived;
    vec3 tint = mix(tintAt(lens[i]), hot, last);

    light += vec3(.5, .56, .66) * (rim + bevel) * glint * .34;
    light += vec3(.5, .56, .66) * inside * pow(r, 6.) * .045;

    // Diffraction rings, as a telescope draws a star.
    // Each color of light makes rings of its own size.
    vec3 rings = .5 + .5 * cos(r * vec3(39., 46., 54.) - time * 1.6);
    rings = mix(rings, vec3(.5), smoothstep(.02, .07, footprint));
    vec3 airy = rings / (1. + pow(r * 6.5, 2.1));
    float wash = exp(-r * 2.4) * .16;
    light += tint * lit[i] * inside * (airy * (1.1 + last * 1.5) + wash * (1. + last * 2.));
    light += tint * lit[i] * (rim * (.55 + .8 * last) + bevel) * (.45 + .55 * glint);
  }

  // Nearest point of the beam to this ray.
  float along = -dot(eye.yz, ray.yz) / max(dot(ray.yz, ray.yz), 1e-5);
  vec3 near = eye + ray * along;
  float depth = along;
  float distance = length(near.yz);
  vec3 tip = vec3(head, 0., 0.);
  float toTip = max(dot(tip - eye, ray), 0.);
  float fromTip = length(eye + ray * toTip - tip);
  if (along < 0. || near.x > head) { distance = fromTip; depth = toTip; }
  float width = max(.011, pixel * depth * .8);
  float pulse = .8 + .35 * pow(.5 + .5 * sin(near.x * 1.7 - time * 3.2), 6.);
  pulse *= smoothstep(-48., -13., near.x);
  light += tintAt(near.x) * pulse * (exp(-pow(distance / width, 2.)) * 5. + .0042 / (distance * distance + .003));

  // The answer.
  light += hot * arrived * (.05 / (fromTip * fromTip + .012) + .05 / (fromTip + .25));

  vec3 color = 1. - exp(-light);
  color += (hash(gl_FragCoord.xy + fract(time)) - .5) / 160.;
  gl_FragColor = vec4(color + vec3(.0196, .0196, .0235), 1.);
}
`;

type Vec3 = [number, number, number];

const subtract = (a: Vec3, b: Vec3): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

export interface Camera {
  eye: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  /** In CSS pixels, from the top left corner. */
  center: [number, number];
  focal: number;
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/**
 * `x` and `y` are where the pointer is, from -1 to 1. `scroll` goes from 0 to 1
 * as the hero leaves the screen, and swings the camera to look down the beam.
 */
export function cameraFor(
  width: number,
  height: number,
  x: number,
  y: number,
  scroll: number,
): Camera {
  const wide = width >= 1024;
  const swing = scroll * scroll * (3 - 2 * scroll);
  const eye: Vec3 = wide
    ? [
        mix(9.2, 11.4, swing) + x * 0.35,
        mix(-1.5, -0.5, swing) - y * 0.25,
        mix(7, 1.5, swing),
      ]
    : [
        mix(9.5, 11, swing) + x * 0.2,
        mix(2.6, 0.9, swing) - y * 0.2,
        mix(4.6, 1.4, swing),
      ];
  const target: Vec3 = wide ? [0.4, 0, 0] : [0, 0, 0];
  const forward = normalize(subtract(target, eye));
  const right = normalize(cross(forward, [0, 1, 0]));
  return {
    eye,
    right,
    up: cross(right, forward),
    forward,
    center: wide
      ? [width * 0.58, Math.max(height * 0.62, 540) + swing * height * 0.12]
      : [width * 0.5, height - 400],
    focal: wide
      ? Math.max(width * 0.98, height * 1.35)
      : Math.min(width, 560) * 1.4,
  };
}

/** Where a point of the scene falls on the canvas, in CSS pixels. */
export function project(camera: Camera, point: Vec3): [number, number] {
  const offset = subtract(point, camera.eye);
  const depth = dot(offset, camera.forward);
  return [
    camera.center[0] + (dot(offset, camera.right) / depth) * camera.focal,
    camera.center[1] - (dot(offset, camera.up) / depth) * camera.focal,
  ];
}
