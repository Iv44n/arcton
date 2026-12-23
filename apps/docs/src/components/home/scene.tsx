"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import {
  type Camera,
  cameraFor,
  fragmentShader,
  LENSES,
  project,
  SOURCE,
  vertexShader,
} from "@/lib/home/optics";

export interface SceneState {
  /** Lenses the request has gone through, in order. */
  path: number[];
  reached: number;
  rejected: boolean;
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexShader],
    [gl.FRAGMENT_SHADER, fragmentShader],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

export function Scene({
  state,
  labels,
}: {
  state: SceneState;
  labels: readonly string[];
}) {
  const root = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const names = useRef<(HTMLSpanElement | null)[]>([]);
  const latest = useRef(state);
  const redraw = useRef<() => void>(null);

  useEffect(() => {
    latest.current = state;
    redraw.current?.();
  }, [state]);

  useEffect(() => {
    const box = root.current;
    const canvas = canvasRef.current;
    if (!box || !canvas) return;

    const gl = canvas.getContext("webgl", { alpha: false, antialias: false });
    const program = gl && createProgram(gl);
    const uniform = new Map<string, WebGLUniformLocation | null>();
    if (gl && program) {
      // biome-ignore lint/correctness/useHookAtTopLevel: a WebGL call, not a hook
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 3, -1, -1, 3]),
        gl.STATIC_DRAW,
      );
      gl.enableVertexAttribArray(0);
      gl.bindAttribLocation(program, 0, "position");
      gl.vertexAttribPointer(
        gl.getAttribLocation(program, "position"),
        2,
        gl.FLOAT,
        false,
        0,
        0,
      );
    }
    const at = (name: string) => {
      if (!gl || !program) return null;
      if (!uniform.has(name))
        uniform.set(name, gl.getUniformLocation(program, name));
      return uniform.get(name) ?? null;
    };

    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const lit = LENSES.map(() => 0);
    const pointer = { x: 0, y: 0, toX: 0, toY: 0 };
    let width = 0;
    let height = 0;
    let scale = 1;
    let head = SOURCE;
    let arrived = 0;
    let rejected = 0;
    let previous = 0;
    let frame = 0;
    let visible = true;

    function draw(now: number) {
      frame = 0;
      const delta = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      const { path, reached, rejected: refused } = latest.current;
      const lens = path[reached - 1];
      const target = lens === undefined ? SOURCE : (LENSES[lens] as number);
      const instant = still.matches;
      const ease = (rate: number) =>
        instant ? 1 : 1 - Math.exp(-delta * rate);

      if (target < head - 0.01) {
        head = target;
        arrived = 0;
        lit.fill(0);
      }
      head += (target - head) * ease(11);
      const there = reached >= path.length && Math.abs(target - head) < 0.05;
      arrived += ((there ? 1 : 0) - arrived) * ease(9);
      rejected +=
        ((refused ? 1 : 0) - rejected) * (arrived < 0.05 ? 1 : ease(9));
      for (let i = 0; i < lit.length; i++) {
        const on =
          path.slice(0, reached).includes(i) &&
          head > (LENSES[i] as number) - 0.15;
        lit[i] =
          (lit[i] as number) + ((on ? 1 : 0) - (lit[i] as number)) * ease(10);
      }
      pointer.x += (pointer.toX - pointer.x) * ease(3);
      pointer.y += (pointer.toY - pointer.y) * ease(3);

      const camera = cameraFor(
        width,
        height,
        pointer.x,
        pointer.y,
        instant ? 0 : Math.min(Math.max(window.scrollY / height, 0), 1),
      );
      place(camera);
      if (gl && program) paint(gl, camera, instant ? 0 : now / 1000);
      if (visible && !instant) frame = requestAnimationFrame(draw);
    }

    function place(camera: Camera) {
      names.current.forEach((name, i) => {
        if (!name) return;
        const [x, y] = project(camera, [LENSES[i] as number, -1.08, 0]);
        name.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translateX(-50%)`;
        name.style.visibility = "visible";
      });
    }

    function paint(gl: WebGLRenderingContext, camera: Camera, time: number) {
      gl.uniform2f(at("size"), width * scale, height * scale);
      gl.uniform2f(
        at("center"),
        camera.center[0] * scale,
        (height - camera.center[1]) * scale,
      );
      gl.uniform1f(at("focal"), camera.focal * scale);
      gl.uniform1f(at("time"), time % 1000);
      gl.uniform3fv(at("eye"), camera.eye);
      gl.uniform3fv(at("right"), camera.right);
      gl.uniform3fv(at("up"), camera.up);
      gl.uniform3fv(at("forward"), camera.forward);
      gl.uniform1fv(at("lens"), LENSES);
      gl.uniform1fv(at("lit"), lit);
      gl.uniform1f(at("head"), head);
      gl.uniform1f(at("arrived"), arrived);
      gl.uniform1f(at("rejected"), rejected);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function wake() {
      if (frame || !visible) return;
      previous = performance.now();
      frame = requestAnimationFrame(draw);
    }
    redraw.current = wake;

    const resizes = new ResizeObserver(([entry]) => {
      if (!entry) return;
      width = entry.contentRect.width;
      height = entry.contentRect.height;
      // Light has no hard edges: more pixels would cost more and look the same.
      scale = Math.min(window.devicePixelRatio, 1.5);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      gl?.viewport(0, 0, canvas.width, canvas.height);
      wake();
    });
    const sights = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
      wake();
    });
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      pointer.toX = (event.clientX / window.innerWidth) * 2 - 1;
      pointer.toY = (event.clientY / window.innerHeight) * 2 - 1;
    };

    resizes.observe(box);
    sights.observe(box);
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      redraw.current = null;
      resizes.disconnect();
      sights.disconnect();
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  const passed = state.path.slice(0, state.reached);
  const end = state.path.at(-1);

  return (
    <div ref={root} aria-hidden className="absolute inset-0 overflow-hidden">
      <canvas
        ref={canvasRef}
        className="mask-b-from-80% absolute inset-0 size-full"
      />
      {labels.map((label, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the labels never change
          key={i}
          ref={(node) => {
            names.current[i] = node;
          }}
          className={cn(
            "invisible absolute top-0 left-0 whitespace-nowrap pt-2 font-mono text-xs transition-colors duration-300",
            !passed.includes(i) && "text-fd-muted-foreground max-lg:hidden",
            passed.includes(i) &&
              (i === end && state.rejected
                ? "text-ember"
                : "text-fd-foreground"),
          )}
        >
          {label}
        </span>
      ))}
    </div>
  );
}
