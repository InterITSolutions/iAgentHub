import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type WheelEvent } from 'react';
import type { AccessChoice, AccessState, AccessTimeGrant, HubSession, IMonitoringState, Schedule, SessionStatus, Team } from '../shared/types';
import { errorText, hub, isMac } from './api';
import { AgentBadge } from './Agents';
import { Modal } from './Modals';
import { useCrossChecks } from './CrossCheck';
import { dictateInto, finishDictating, useDictating, useDictationEnds, useDictationState } from './Dictation';
import { useUnsent } from './unsent';
import { UnsentFailed } from './UnsentFailed';
import { TerminalPane } from './TerminalPane';
import { displayName, firstLine } from './util';
import { visible } from '../shared/visible';
import './overview.css';
import { AGENT_LABEL, asAgent } from '../shared/agents';

const TAU = Math.PI * 2;
const HOLO = '#5fe1ff';
const FONT = 'Bahnschrift, "DIN Alternate", "Avenir Next Condensed", "Segoe UI", sans-serif';
const COLORS: Record<SessionStatus, string> = {
  working: '#56c2e6', waiting: '#f4b740', idle: '#74d39a', error: '#f07178', starting: '#375e74', ended: '#5c6068',
};
/** Each group on the map has a colour of its own, so the map reads at a glance. */
const HUES = ['#5fe1ff', '#b68cff', '#ff7ad9', '#ffb357', '#7dffa8', '#6aa8ff', '#ff8a6a', '#4ff0d0'];
/** Claude, Codex and Gemini wear their own colour round each agent. */
const AGENT_HUE: Record<string, string> = { claude: '#ff9e6b', codex: '#a48bff', gemini: '#4f9dff' };
const fade = (color: string, alpha: number) => `${color}${Math.round(255 * Math.max(0, Math.min(1, alpha))).toString(16).padStart(2, '0')}`;
const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
const font = (size: number, bold = false) => `${bold ? '600 ' : ''}${size}px ${FONT}`;
const needsYou = (s: HubSession) => s.status === 'waiting' || s.status === 'error';

function what(s: HubSession) {
  switch (s.status) {
    case 'working': return s.activity || 'Working';
    case 'waiting': return 'Needs you';
    case 'error': return 'Stopped with an error';
    case 'starting': return 'Starting';
    case 'ended': return 'Closed';
    case 'idle': return 'Ready';
  }
}

function duration(since: number, now: number) {
  const mins = Math.floor((now - since) / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min`;
}

interface System {
  name: string;
  kind: 'team' | 'group' | 'none';
  core?: HubSession;
  members: HubSession[];
}

function organize(sessions: HubSession[], teams: Team[]) {
  const teamById = new Map(teams.map((team) => [team.id, team]));
  const teamByManager = new Map(teams.map((team) => [team.managerId, team]));
  const locations = new Map<string, string>();
  const systems = new Map<string, System>();
  const items = sessions.filter((s) => s.alive);
  const managers = new Map<string, string>();
  for (const s of items) {
    const team = s.team ? teamById.get(s.team.id) : teamByManager.get(s.id);
    const teamId = team?.id ?? s.team?.id;
    const kind = teamId ? 'team' : s.group ? 'group' : 'none';
    const name = teamId ? team?.name || s.group || 'Team' : s.group || 'No group';
    const key = `${kind}:${teamId ?? name}`;
    const manager = team ? team.managerId === s.id : s.team?.role === 'manager';
    let system = systems.get(key);
    if (!system) {
      system = { name, kind, members: [] };
      systems.set(key, system);
    }
    if (manager) {
      system.core = s;
      if (teamId) managers.set(teamId, s.id);
    } else system.members.push(s);
    locations.set(s.id, teamId ? `${name} · ${manager ? 'manager' : s.team?.job || 'worker'}` : name);
  }
  const order = { team: 0, group: 1, none: 2 };
  return {
    items, locations, managers,
    systems: [...systems.values()].sort((a, b) => order[a.kind] - order[b.kind] || (a.kind === 'group' ? b.members.length - a.members.length : 0)),
    byId: new Map(items.map((s) => [s.id, s])),
    work: items.filter((s) => s.status === 'working').sort((a, b) => a.statusSince - b.statusSince),
    waiting: items.filter(needsYou),
    ready: items.filter((s) => s.status === 'idle'),
  };
}

type Overview = ReturnType<typeof organize>;
interface Point { x: number; y: number }
interface Rect extends Point { w: number; h: number }
type Side = 'right' | 'left' | 'above' | 'below';
interface Label extends Rect {
  name: string;
  detail: string;
  align: CanvasTextAlign;
  leader: boolean;
}
interface MapNode extends Point {
  id: string;
  r: number;
  angle: number;
  side: Side;
  core: boolean;
  showDetail: boolean;
  badge: number;
  label?: Label;
}
interface Orbit extends Point {
  system: System;
  r: number;
  coreR: number;
  heading: Rect;
  title: string;
  nodes: MapNode[];
  cell?: Rect;
}
interface Scene {
  orbits: Orbit[];
  center: Point;
  hubR: number;
  size: number;
  detailSize: number;
  occupied: Rect[];
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const square = (p: Point, r: number): Rect => ({ x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 });
const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const inBounds = (r: Rect, width: number, height: number) => r.x >= 6 && r.y >= 6 && r.x + r.w <= width - 6 && r.y + r.h <= height - 6;
const along = (from: Point, to: Point, t: number): Point => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });

function fitText(ctx: CanvasRenderingContext2D, value: string, width: number) {
  const line = firstLine(value, 220);
  if (ctx.measureText(line).width <= width) return line;
  const chars = Array.from(line);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (ctx.measureText(`${chars.slice(0, middle).join('')}…`).width <= width) low = middle;
    else high = middle - 1;
  }
  return `${chars.slice(0, low).join('')}…`;
}

function heading(ctx: CanvasRenderingContext2D, system: System, point: Point, top: number, size: number, width: number) {
  ctx.font = font(size, true);
  const suffix = system.kind === 'team' ? ' · team' : '';
  const title = fitText(ctx, system.name, width - ctx.measureText(suffix).width) + suffix;
  const titleWidth = ctx.measureText(title).width;
  const total = system.members.length + Number(!!system.core);
  ctx.font = font(Math.max(11, size - 2));
  const w = Math.max(titleWidth, ctx.measureText(`${total} of ${total} at work`).width) + 4;
  return { title, heading: { x: point.x - w / 2, y: top, w, h: size + Math.max(11, size - 2) + 4 } };
}

function makeOrbit(ctx: CanvasRenderingContext2D, system: System, point: Point, r: number, size: number, width: number, cell?: Rect): Orbit {
  const count = system.members.length;
  const crowded = count + Number(!!system.core) > 6;
  const chord = count > 1 ? 2 * r * Math.sin(Math.PI / count) : Infinity;
  const nodeR = Math.min(crowded ? 10 : 14, cell ? r * 0.38 : 14, cell && cell.h < 72 ? 4 : 14, chord * 0.32);
  const coreR = Math.min(system.kind === 'team' ? 30 : 20, cell ? r * 0.46 : 30, cell && cell.h < 72 ? 5 : 30, count ? r - nodeR - 2 : Infinity);
  const nodes = system.members.map((s, i): MapNode => {
    const angle = cell && count === 1 ? 0 : -Math.PI / 2 + TAU * (i + 0.5) / count;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    return {
      id: s.id, x: point.x + x * r, y: point.y + y * r, angle, r: nodeR, core: false,
      side: y < -0.85 ? 'above' : y > 0.85 ? 'below' : x >= 0 ? 'right' : 'left',
      showDetail: !crowded || needsYou(s),
      badge: s.team?.role === 'worker' ? s.queue?.length ?? 0 : 0,
    };
  });
  if (system.core) {
    nodes.push({ ...point, id: system.core.id, r: Math.min(24, coreR), angle: Math.PI / 2, side: 'below', core: true,
      showDetail: !crowded || needsYou(system.core), badge: 0 });
  }
  const highest = Math.min(point.y - coreR, ...nodes.map((node) => node.y - (node.core ? coreR : node.r)));
  const top = Math.max(cell?.y ?? 0, highest - size - Math.max(11, size - 2) - 24);
  return { ...point, ...heading(ctx, system, point, top, size, width), system, r, coreR, nodes, cell };
}

const SYSTEM_OFFSETS = Array.from({ length: 81 }, (_, i) => ({ x: (i % 9 - 4) * 24, y: (Math.floor(i / 9) - 4) * 24 }))
  .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));

function arrangeOrbits(ctx: CanvasRenderingContext2D, systems: System[], width: number, height: number, center: Point, hubR: number, size: number, scale: number, reserved: Rect[]) {
  const orbits: Orbit[] = [];
  const edge = Math.min(width, height);
  for (const [i, system] of systems.entries()) {
    const r = Math.min(edge * 0.17, 52 + system.members.length * 11) * scale;
    const angle = -Math.PI / 2 + TAU * i / systems.length + (systems.length === 2 ? Math.PI / 2 : 0);
    const single = systems.length === 1;
    const preferred = single ? center : { x: center.x + Math.cos(angle) * width * 0.31, y: center.y + Math.sin(angle) * height * 0.29 };
    const offsets = single ? [{ x: 0, y: 0 }] : SYSTEM_OFFSETS;
    const footprint = r + (system.members.length ? 18 : 8);
    let orbit: Orbit | undefined;
    for (const offset of offsets) {
      const x = Math.max(footprint + 8, Math.min(width - footprint - 8, preferred.x + offset.x));
      const y = Math.max(footprint + size + 22, Math.min(height - footprint - 8, preferred.y + offset.y));
      if (hubR && distance(center, { x, y }) < footprint + hubR * 1.2 + 8) continue;
      if (orbits.some((other) => distance(other, { x, y }) < other.r + footprint + 8)) continue;
      const candidate = makeOrbit(ctx, system, { x, y }, r, size, Math.min(220, x * 2 - 20, (width - x) * 2 - 20));
      if (!inBounds(candidate.heading, width, height) || reserved.some((box) => intersects(candidate.heading, box))) continue;
      if (orbits.some((other) => intersects(candidate.heading, other.heading))) continue;
      orbit = candidate;
      break;
    }
    if (!orbit) return undefined;
    orbits.push(orbit);
  }
  const headings = orbits.map((orbit) => orbit.heading);
  const positions = orbits.flatMap((orbit) => orbit.nodes.map((node) => square(node, node.r + 2)));
  if ([...reserved, ...headings].some((box) => positions.some((node) => intersects(box, node)))) return undefined;
  return orbits;
}

// For many separate systems, use evenly spaced slots around the center so each system still has its own orbit.
function compactOrbits(ctx: CanvasRenderingContext2D, systems: System[], width: number, height: number, center: Point, hubR: number) {
  const top = 56;
  const available = Math.max(1, height - top - (width < 880 ? 123 : 105));
  const slots = systems.length + Number(!!hubR);
  let best: { cells: Rect[]; hub: Point; radius: number; score: number } | undefined;
  for (let columns = 1; columns <= slots; columns++) {
    const rows = Math.ceil(slots / columns);
    const w = (width - 16) / columns;
    const h = available / rows;
    const cells = Array.from({ length: rows * columns }, (_, i) => ({ x: 8 + i % columns * w, y: top + Math.floor(i / columns) * h, w, h }));
    const midpoint = (cell: Rect) => ({ x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 });
    const middle = cells.reduce((nearest, cell, i) => distance(midpoint(cell), center) < distance(midpoint(cells[nearest]), center) ? i : nearest, 0);
    const radius = Math.max(0, Math.min(hubR, (Math.min(w, h) / 2 - 8) / 1.2));
    let hub = center;
    if (hubR) {
      const cell = cells.splice(middle, 1)[0];
      const inset = Math.min(w / 2, h / 2, radius * 1.2 + 8);
      hub = {
        x: Math.max(cell.x + inset, Math.min(cell.x + w - inset, center.x)),
        y: Math.max(cell.y + inset, Math.min(cell.y + h - inset, center.y)),
      };
    }
    const score = Math.min(w * 0.84, h) - distance(hub, center) * 0.06;
    if (!best || score > best.score) best = { cells, hub, radius, score };
  }
  if (!best) return { orbits: [], center, hubR };
  const { cells, hub, radius } = best;
  const angle = (b: Rect) => (Math.atan2(b.y + b.h / 2 - hub.y, b.x + b.w / 2 - hub.x) + 2.5 * Math.PI) % TAU;
  cells.sort((a, b) => angle(a) - angle(b));
  const orbits = systems.map((system, i) => {
    const cell = cells[i];
    const tiny = cell.h < 105 && system.members.length <= 2 && !system.core;
    const point = systems.length === 1 ? center : { x: cell.x + cell.w / 2, y: cell.y + (tiny ? (cell.h < 72 ? 31.5 : 37) : (cell.h + 27) / 2) };
    const vertical = tiny ? cell.h * 0.19 : Math.min(cell.h * 0.28, Math.max(6, (cell.h - 27) / 2 - 12));
    const r = Math.min(52 + system.members.length * 11, Math.min(width, height) * (systems.length === 1 ? 0.17 : 0.119), cell.w * 0.33, vertical);
    return makeOrbit(ctx, system, point, r, 11, Math.max(30, cell.w - 8), cell);
  });
  return { orbits, center: hub, hubR: radius };
}

function labelAt(node: MapNode, side: Side, w: number, h: number, shift: number, gap: number): Rect {
  switch (side) {
    case 'right': return { x: node.x + gap, y: node.y - h / 2 + shift, w, h };
    case 'left': return { x: node.x - gap - w, y: node.y - h / 2 + shift, w, h };
    case 'above': return { x: node.x - w / 2 + shift, y: node.y - gap - h, w, h };
    case 'below': return { x: node.x - w / 2 + shift, y: node.y + gap, w, h };
  }
}

function placeLabels(ctx: CanvasRenderingContext2D, scene: Scene, model: Overview, width: number, height: number, activityOnHover: boolean, compact: boolean) {
  const nodes = scene.orbits.flatMap((orbit) => orbit.nodes);
  const occupied = scene.occupied;
  for (const orbit of scene.orbits) {
    occupied.push(orbit.heading);
    if (!orbit.system.core) occupied.push(square(orbit, orbit.coreR + 1));
  }
  for (const node of nodes) {
    occupied.push(square(node, node.r + Math.min(5, node.r * 0.55)));
    if (node.badge) occupied.push(badgeBox(node, node.badge));
  }
  const hasRoom = (box: Rect) => inBounds(box, width, height) && !occupied.some((other) => intersects(box, other));
  if (compact) for (const orbit of scene.orbits) {
    const cell = orbit.cell!;
    if (cell.h >= 105 || orbit.nodes.length > 2 || orbit.system.core) continue;
    const columns = orbit.nodes.length;
    const w = cell.w / columns - 4;
    const y = orbit.y + Math.max(...orbit.nodes.map((node) => node.r)) * 1.55 + 1;
    for (const node of orbit.nodes) {
      const s = model.byId.get(node.id)!;
      const x = columns === 1 ? cell.x + 2 : (node.x < orbit.x ? cell.x : cell.x + cell.w / 2) + 2;
      ctx.font = font(scene.size, true);
      const name = fitText(ctx, displayName(s), w - 4);
      ctx.font = font(scene.detailSize);
      const detail = needsYou(s) ? fitText(ctx, what(s), w - 4) : '';
      const h = scene.size + (detail ? scene.detailSize + 2 : 0);
      const box = { x, y, w, h };
      if (!hasRoom(box)) continue;
      node.label = { ...box, name, detail, align: 'center', leader: columns === 2 };
      occupied.push(box);
    }
  }
  const pending = nodes.map((node) => ({ node, session: model.byId.get(node.id)! }));
  const stages = compact ? [0, 1, 2, 3] : [0, 1, 2];
  for (const stage of stages) {
    for (const { node, session } of pending) {
      if (node.label) continue;
      const detail = node.showDetail && (!activityOnHover || session.status !== 'working') ? what(session) : '';
      const max = stage === 0 ? (scene.size === 11 ? 112 : 176) : stage === 1 ? 108 : stage === 2 ? 64 : 48;
      ctx.font = font(scene.size, true);
      const name = fitText(ctx, displayName(session), max);
      const nameWidth = ctx.measureText(name).width;
      ctx.font = font(scene.detailSize);
      const sub = fitText(ctx, detail, session.status === 'error' && !compact ? Math.max(max, 105) : max);
      const w = Math.max(nameWidth, ctx.measureText(sub).width) + 6;
      const h = scene.size + 4 + (sub ? scene.detailSize + 2 : 0);
      const sides: Side[] = [node.side, 'right', 'left', 'above', 'below'];
      const shifts = stage === 0 ? [0] : stage === 1 ? [0, -12, 12, -24, 24] : [0, -12, 12, -24, 24, -40, 40, -60, 60];
      const gap = node.r + (compact ? 5 : 10);
      for (const shift of shifts) {
        for (const side of sides) {
          const box = labelAt(node, side, w, h, shift, gap);
          if (!hasRoom(box)) continue;
          const align = side === 'right' ? 'left' : side === 'left' ? 'right' : 'center';
          node.label = { ...box, name, detail: sub, align, leader: Math.abs(shift) >= 24 || side !== node.side };
          break;
        }
        if (node.label) break;
      }
      if (stage === 3 && !node.label) {
        let closest = Infinity;
        for (let y = 8; y <= height - h - 6; y += 6) for (let x = 8; x <= width - w - 6; x += 6) {
          const d = distance(node, { x: x + w / 2, y: y + h / 2 });
          if (d >= closest || !hasRoom({ x, y, w, h })) continue;
          closest = d;
          node.label = { x, y, w, h, name, detail: sub, align: 'center', leader: true };
        }
      }
      if (node.label) occupied.push(node.label);
    }
  }
  return nodes.every((node) => !!node.label);
}

function layout(ctx: CanvasRenderingContext2D, model: Overview, width: number, height: number): Scene {
  const center = { x: width / 2, y: height / 2 + 12 };
  const hubR = model.systems.length === 1 ? 0 : Math.min(width, height) * 0.06;
  const reserved: Rect[] = [
    { x: 0, y: 0, w: 158, h: 55 },
    { x: width - 48, y: 0, w: 48, h: 50 },
    { x: 0, y: height - (width < 880 ? 123 : 105), w: Math.min(width - 32, 490), h: 123 },
    { x: width - 300, y: height - 35, w: 300, h: 35 },
  ];
  if (hubR) reserved.push(square(center, hubR * 1.2 + 8));
  for (const [scale, size, activityOnHover] of [[1, 14, false], [0.85, 14, false], [0.7, 14, false], [0.7, 12, false], [0.7, 11, false], [0.7, 11, true]] as const) {
    const orbits = arrangeOrbits(ctx, model.systems, width, height, center, hubR, size, scale, reserved);
    if (!orbits) continue;
    const scene = { orbits, center, hubR, size, detailSize: Math.max(11, size - 2), occupied: [...reserved] };
    if (placeLabels(ctx, scene, model, width, height, activityOnHover, false)) return scene;
  }
  const compact = compactOrbits(ctx, model.systems, width, height, center, hubR);
  const scene = { ...compact, size: 11, detailSize: 11, occupied: reserved.slice(0, 4) };
  if (scene.hubR > 0) scene.occupied.push(square(scene.center, scene.hubR * 1.2 + 8));
  placeLabels(ctx, scene, model, width, height, true, true);
  return scene;
}

function badgeBox(node: MapNode, count: number): Rect {
  const w = Math.max(12, String(count).length * 7 + 4);
  return { x: node.x + node.r * 0.6, y: node.y - node.r - 10, w, h: 13 };
}

interface Particle {
  from: string;
  to?: string;
  progress: number;
  speed: number;
  color: string;
}
interface Sound {
  chars: number;
  target: number;
  level: number;
}
/** A ring that runs out from an agent when something happens to it. */
interface Wave {
  id: string;
  color: string;
  at: number;
  size: number;
}
interface Star {
  x: number;
  y: number;
  z: number;
  phase: number;
  speed: number;
}
interface Shooting {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
}
/** screen = world × s + (x, y) */
interface Camera {
  s: number;
  x: number;
  y: number;
}
interface Animation {
  time: number;
  bootAt: number;
  spin: number;
  ticks: number;
  inner: number;
  sound: Map<string, Sound>;
  flashes: Map<string, number>;
  particles: Particle[];
  waves: Wave[];
  stars: Star[];
  shooting?: Shooting;
  /** How far each agent has grown under the pointer or while chosen, 0 to 1. */
  grow: Map<string, number>;
  cam: Camera;
  /** When a message was last sent from each agent's chat (for the light that runs to the agent). */
  sent: Map<string, number>;
}

/** An agent's chat open over the map, where it is on the screen (the light runs from the agent to it). */
interface HoloRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the light from an agent meets its chat: the nearest point of the chat's edge (none when the agent is under it). */
function anchorOn(r: HoloRect, from: Point): Point | null {
  const x = Math.max(r.x, Math.min(r.x + r.w, from.x));
  const y = Math.max(r.y, Math.min(r.y + r.h, from.y));
  if (x === from.x && y === from.y) return null;
  // On the side that faces the agent; at least 24 px from a corner, so it meets the frame and not its corner marks.
  if (from.x < r.x || from.x > r.x + r.w) return { x, y: Math.max(r.y + 24, Math.min(r.y + r.h - 24, y)) };
  return { x: Math.max(r.x + 24, Math.min(r.x + r.w - 24, x)), y };
}

function makeStars(): Star[] {
  return Array.from({ length: 260 }, () => ({ x: Math.random(), y: Math.random(), z: 0.12 + Math.random() ** 2 * 0.88, phase: Math.random() * TAU, speed: 0.4 + Math.random() * 1.8 }));
}

const toScreen = (cam: Camera, p: Point): Point => ({ x: p.x * cam.s + cam.x, y: p.y * cam.s + cam.y });
const toWorld = (cam: Camera, p: Point): Point => ({ x: (p.x - cam.x) / cam.s, y: (p.y - cam.y) / cam.s });
const bezier = (a: Point, b: Point, c: Point, d: Point, t: number): Point => {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
};
const curve = (a: Point, c: Point, b: Point, t: number): Point => {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
};
interface DrawnNode extends MapNode {
  opacity: number;
  origin: Point;
}

function arc(ctx: CanvasRenderingContext2D, p: Point, r: number, start: number, end: number, width: number, color: string) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, start, end);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function dot(ctx: CanvasRenderingContext2D, p: Point, r: number, color: string | CanvasGradient) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
}

function glow(ctx: CanvasRenderingContext2D, p: Point, r: number, color: string, alpha: number) {
  const gradient = ctx.createRadialGradient(p.x, p.y, r * 0.15, p.x, p.y, r);
  gradient.addColorStop(0, fade(color, alpha));
  gradient.addColorStop(1, fade(color, 0));
  dot(ctx, p, r, gradient);
}

function line(ctx: CanvasRenderingContext2D, from: Point, to: Point, color: string | CanvasGradient, width = 1) {
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

/** Deep space behind the map: two slow clouds of light, stars at different depths that move with the view, now and then a falling star. */
function sky(ctx: CanvasRenderingContext2D, anim: Animation, width: number, height: number, boot: number, dt: number, reduced: boolean) {
  const t = reduced ? 0 : anim.time;
  const on = ease(boot * 1.4);
  const cloud = (cx: number, cy: number, r: number, color: string, alpha: number) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, fade(color, alpha * on));
    g.addColorStop(1, fade(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);
  };
  cloud(width * (0.28 + Math.sin(t * 0.031) * 0.06), height * (0.3 + Math.cos(t * 0.027) * 0.07), Math.max(width, height) * 0.55, '#1b6b8a', 0.16);
  cloud(width * (0.72 + Math.cos(t * 0.023) * 0.05), height * (0.74 + Math.sin(t * 0.035) * 0.06), Math.max(width, height) * 0.5, '#3a2f8f', 0.17);
  cloud(width * (0.86 + Math.sin(t * 0.019) * 0.05), height * (0.18 + Math.cos(t * 0.021) * 0.06), Math.max(width, height) * 0.38, '#8a2b7f', 0.11);
  cloud(width * (0.12 + Math.cos(t * 0.017) * 0.04), height * (0.84 + Math.sin(t * 0.025) * 0.05), Math.max(width, height) * 0.34, '#1f7a5c', 0.09);
  const cam = anim.cam;
  for (const st of anim.stars) {
    const px = (((st.x * width + cam.x * st.z * 0.3 + t * 3 * st.z) % width) + width) % width;
    const py = (((st.y * height + cam.y * st.z * 0.3) % height) + height) % height;
    const twinkle = reduced ? 0.75 : 0.55 + 0.45 * Math.sin(t * st.speed + st.phase);
    const size = 0.6 + st.z * 1.5;
    ctx.fillStyle = fade(st.z > 0.9 ? HUES[Math.floor(st.phase * 7) % HUES.length] : st.z > 0.75 ? '#e4fbff' : HOLO, (0.1 + st.z * 0.6) * twinkle * on);
    ctx.fillRect(px, py, size, size);
  }
  if (reduced) return;
  if (!anim.shooting && Math.random() < dt / 7) {
    const fromLeft = Math.random() < 0.5;
    anim.shooting = { x: fromLeft ? Math.random() * width * 0.5 : width * (0.5 + Math.random() * 0.5), y: Math.random() * height * 0.35, vx: (fromLeft ? 1 : -1) * (520 + Math.random() * 260), vy: 210 + Math.random() * 140, age: 0 };
  }
  const s = anim.shooting;
  if (s) {
    s.age += dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    const life = 1 - s.age / 1.1;
    if (life <= 0) anim.shooting = undefined;
    else {
      const tail = { x: s.x - s.vx * 0.16, y: s.y - s.vy * 0.16 };
      const g = ctx.createLinearGradient(tail.x, tail.y, s.x, s.y);
      g.addColorStop(0, fade('#e4fbff', 0));
      g.addColorStop(1, fade('#e4fbff', 0.8 * life));
      line(ctx, tail, s, g, 1.6);
      dot(ctx, s, 1.6, fade('#ffffff', life));
    }
  }
}

function vignette(ctx: CanvasRenderingContext2D, { x, y }: Point, width: number, height: number) {
  const edge = Math.max(width, height);
  const v = ctx.createRadialGradient(x, y, Math.min(width, height) * 0.35, x, y, edge * 0.8);
  v.addColorStop(0, '#03070b00');
  v.addColorStop(1, '#03070bb0');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, width, height);
}

/** The dot grid and the sweep, in the map: they move and zoom with it. `view` is the part of the map on screen. */
function backdrop(ctx: CanvasRenderingContext2D, { x, y }: Point, view: Rect, boot: number, time: number, reduced: boolean) {
  const width = view.w;
  const height = view.h;
  const edge = Math.max(width, height);
  const x0 = view.x + ((((x - view.x) % 28) + 28) % 28);
  const y0 = view.y + ((((y - view.y) % 28) + 28) % 28);
  for (let gx = x0; gx < view.x + width; gx += 28) for (let gy = y0; gy < view.y + height; gy += 28) {
    const alpha = (0.15 - Math.hypot(gx - x, gy - y) / edge * 0.26) * ease(boot * 1.5);
    if (alpha < 0.01) continue;
    ctx.fillStyle = fade(HOLO, alpha);
    ctx.fillRect(gx, gy, 1.2, 1.2);
  }
  if (!reduced && boot > 0.6) {
    const sweep = ctx.createConicGradient(time * 0.6, x, y);
    sweep.addColorStop(0, fade(HOLO, 0.09));
    sweep.addColorStop(0.07, fade(HOLO, 0));
    sweep.addColorStop(1, fade(HOLO, 0));
    dot(ctx, { x, y }, edge * 0.6, sweep);
  }
}

function hubCore(ctx: CanvasRenderingContext2D, center: Point, r: number, model: Overview, anim: Animation, boot: number, share: number) {
  const outer = ease(boot / 0.45);
  const inner = ease((boot - 0.1) / 0.5);
  // Its heartbeat: rings that leave the core, faster and brighter the more agents work.
  if (boot >= 1) for (let k = 0; k < 3; k++) {
    const f = (anim.time / (3.2 - share * 1.6) + k / 3) % 1;
    arc(ctx, center, r * (1.3 + f * 3.4), 0, TAU, 1.5 * (1 - f) + 0.3, fade(HOLO, (1 - f) ** 2 * (0.16 + share * 0.3)));
  }
  glow(ctx, center, r * 1.9, HOLO, (0.14 + share * 0.24) * outer);
  for (let i = 0; i < 12; i++) {
    const start = anim.spin + TAU * i / 12;
    arc(ctx, center, r, start, start + (TAU / 12 - 0.09) * outer, 4, fade(HOLO, i % 3 ? 0.42 : 0.85));
  }
  for (let i = 0; i < 60 * inner; i++) {
    const angle = anim.ticks + TAU * i / 60;
    const tick = i % 5 === 0;
    const point = (radius: number): Point => ({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius });
    line(ctx, point(r * 1.2), point(r * 1.2 + (tick ? 7 : 3)), fade(HOLO, tick ? 0.55 : 0.22));
  }
  for (let i = 0; i < 3; i++) {
    const start = anim.inner + TAU * i / 3;
    arc(ctx, center, r * 0.78, start, start + 1.1 * inner, 2, fade(HOLO, 0.5));
  }
  ctx.globalAlpha = ease((boot - 0.52) / 0.4);
  ctx.textAlign = 'center';
  ctx.font = font(Math.max(11, Math.round(r * 0.39)), true);
  ctx.fillStyle = model.waiting.length ? COLORS.waiting : '#d9f6ff';
  const label = model.waiting.length ? `${model.waiting.length} ${model.waiting.length === 1 ? 'needs' : 'need'} you` : `${model.work.length} at work`;
  if (r < 25 || ctx.measureText(label).width > r * 1.5) {
    const [count, ...rest] = label.split(' ');
    ctx.fillText(count, center.x, center.y);
    ctx.fillText(rest.join(' '), center.x, center.y + 12);
  } else ctx.fillText(label, center.x, center.y + r * 0.14);
  ctx.globalAlpha = 1;
}

function orbitRing(ctx: CanvasRenderingContext2D, orbit: Orbit, p: Point, scene: Scene, anim: Animation, boot: number, model: Overview, hue = HOLO) {
  const draw = ease((boot - 0.24) / 0.52);
  if (!draw) return;
  const team = orbit.system.kind === 'team';
  const busy = orbit.nodes.filter((node) => model.byId.get(node.id)?.status === 'working').length;
  const calling = orbit.nodes.some((node) => { const s = model.byId.get(node.id); return !!s && needsYou(s); });
  if (scene.hubR) {
    const length = Math.max(1, distance(scene.center, p));
    const start = along(scene.center, p, Math.min(1, scene.hubR * 1.3 / length));
    const end = along(p, scene.center, Math.min(1, orbit.coreR * 1.3 / length));
    // Bent a little, always the same way round, so the streams look like they spin out of the core.
    const mid = along(start, end, 0.5);
    const bend = Math.min(60, distance(start, end) * 0.18);
    const control = { x: mid.x - ((end.y - start.y) / length) * bend, y: mid.y + ((end.x - start.x) / length) * bend };
    const color = calling ? COLORS.waiting : hue;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.quadraticCurveTo(control.x, control.y, end.x, end.y);
    ctx.lineWidth = 1;
    ctx.strokeStyle = fade(color, (0.1 + Math.min(0.2, busy * 0.06)) * draw);
    ctx.stroke();
    // Lights run out to a group while its agents work, and in from one that needs you.
    const lights = draw < 1 ? 0 : calling ? 2 : busy ? Math.min(4, 1 + busy) : 1;
    for (let i = 0; i < lights; i++) {
      const speed = calling ? 0.5 : busy ? 0.32 + busy * 0.05 : 0.12;
      let f = (anim.time * speed + i / lights + orbit.r * 0.013) % 1;
      if (calling) f = 1 - f;
      for (let k = 0; k < 7; k++) {
        const tail = calling ? f + k * 0.018 : f - k * 0.018;
        if (tail < 0 || tail > 1) continue;
        const q = curve(start, control, end, tail);
        dot(ctx, q, (k ? 1.6 : 2.2) * (1 - k / 8), fade(color, (k ? 0.5 : 1) * (1 - k / 7) * (busy || calling ? 0.95 : 0.45)));
      }
    }
  }
  ctx.setLineDash([2, 6]);
  ctx.lineDashOffset = -anim.spin * 30;
  glow(ctx, p, orbit.r * 1.15, hue, 0.05 * draw);
  arc(ctx, p, orbit.r, -Math.PI / 2, -Math.PI / 2 + TAU * draw, 1, fade(hue, team ? 0.45 : 0.32));
  ctx.setLineDash([]);
  if (team) for (let i = 0; i < 3; i++) {
    const start = anim.ticks * 0.6 + TAU * i / 3;
    arc(ctx, p, orbit.r + Math.min(10, orbit.r * 0.25), start, start + 0.5 * draw, 1.5, fade(hue, 0.45));
  }

  ctx.globalAlpha = ease((boot - 0.65) / 0.34);
  ctx.textAlign = 'center';
  ctx.font = font(scene.size, true);
  ctx.fillStyle = hue;
  const y = orbit.heading.y + p.y - orbit.y + scene.size;
  ctx.fillText(orbit.title, p.x, y);
  ctx.font = font(scene.detailSize);
  ctx.fillStyle = '#678d9a';
  ctx.fillText(`${busy} of ${orbit.nodes.length} at work`, p.x, y + scene.detailSize + 2);
  ctx.globalAlpha = 1;
}

function groupCore(ctx: CanvasRenderingContext2D, orbit: Orbit, p: Point, anim: Animation, boot: number, hue = HOLO) {
  const draw = ease((boot - 0.25) / 0.4);
  if (!draw) return;
  ctx.globalAlpha = draw;
  glow(ctx, p, orbit.coreR * 2, hue, 0.24);
  for (let i = 0; i < 6; i++) {
    const start = anim.spin * 1.4 + TAU * i / 6;
    arc(ctx, p, orbit.coreR, start, start + (TAU / 6 - 0.18) * draw, 2.5, fade(hue, 0.75));
  }
  if (orbit.system.kind !== 'team') {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d9f6ff';
    ctx.font = font(orbit.coreR < 12 ? 11 : 13, true);
    ctx.fillText(String(orbit.system.members.length), p.x, p.y + 4);
  }
  ctx.globalAlpha = 1;
}

function drawNode(ctx: CanvasRenderingContext2D, node: DrawnNode, s: HubSession, anim: Animation, hot: boolean, reduced: boolean) {
  const { r, x, y } = node;
  const color = COLORS[s.status];
  const time = anim.time;
  ctx.globalAlpha = node.opacity;
  const level = reduced || s.status !== 'working' ? 0 : anim.sound.get(s.id)?.level ?? 0;
  if (level > 0.03) {
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) {
      const angle = i * TAU / 48;
      const wave = r + Math.min(7, r * 0.7) + Math.sin(angle * 6 + time / 0.12) * Math.sin(angle * 3 - time / 0.2) * level * Math.min(r * 0.6, node.core ? 9 : 6);
      const wx = x + Math.cos(angle) * wave;
      const wy = y + Math.sin(angle) * wave;
      if (i) ctx.lineTo(wx, wy);
      else ctx.moveTo(wx, wy);
    }
    ctx.strokeStyle = fade(color, 0.5);
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  if (needsYou(s) && !reduced) for (let k = 0; k < 2; k++) {
    const f = (time / 1.7 + k / 2) % 1;
    arc(ctx, node, r + 3 + f * (r * 1.6 + 16), 0, TAU, 1.6 * (1 - f) + 0.2, fade(color, 0.6 * (1 - f) ** 1.5));
  }
  const flashing = reduced ? 0 : Math.max(0, 1 - (time - (anim.flashes.get(s.id) ?? -1)) * 1.5);
  const pulse = s.status === 'working' && !reduced ? 0.5 + 0.5 * Math.sin(time / 0.3 + r) : 0.35;
  glow(ctx, node, r * 2.8, color, 0.3 * pulse + flashing * 0.45 + (hot ? 0.3 : 0));
  dot(ctx, node, r, '#061219');
  // Claude or Codex: three short arcs of its colour turning slowly round it.
  if (!node.core) {
    const agentHue = AGENT_HUE[s.agent ?? 'claude'];
    const ring = r + Math.min(9, r * 0.9);
    for (let i = 0; i < 3; i++) {
      const start = (reduced ? 0 : -time * 0.5) + TAU * i / 3;
      arc(ctx, node, ring, start, start + 0.7, 1.4, fade(agentHue, hot ? 0.9 : 0.55));
    }
  }
  arc(ctx, node, r, 0, TAU, hot ? 2.5 : 1.5, color);
  if (node.core) for (let i = 0; i < 8; i++) {
    const start = (s.status === 'starting' ? 0 : anim.spin * 1.6) + TAU * i / 8;
    arc(ctx, node, r + Math.min(6, r * 0.45), start, start + TAU / 8 - 0.15, 2, fade(color, 0.55));
  }
  if (s.status === 'working') {
    const start = reduced ? 0 : time / 0.26 + r;
    arc(ctx, node, r + Math.min(3.5, r * 0.45), start, start + 1.6, 2, color);
  }
  const on = !needsYou(s) || reduced || Math.floor(time * 2) % 2 === 0;
  if (needsYou(s) && on) {
    const b = r + Math.min(7, r * 0.7);
    const length = Math.min(6, r * 0.75);
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(x + sx * b, y + sy * (b - length));
      ctx.lineTo(x + sx * b, y + sy * b);
      ctx.lineTo(x + sx * (b - length), y + sy * b);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = r < 8 ? 1 : 2;
    ctx.stroke();
  }
  dot(ctx, node, r * (s.status === 'idle' ? 0.32 : 0.24), on ? color : fade(color, 0.3));
  const queued = s.team?.role === 'worker' ? s.queue?.length ?? 0 : 0;
  if (queued) {
    const box = badgeBox(node, queued);
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, 3);
    ctx.fillStyle = '#0b2029';
    ctx.fill();
    ctx.strokeStyle = fade(HOLO, 0.48);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = font(11, true);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d9f6ff';
    ctx.fillText(String(queued), box.x + box.w / 2, box.y + 10);
  }
  ctx.globalAlpha = 1;
}

function drawLabel(ctx: CanvasRenderingContext2D, label: Label, node: DrawnNode, base: MapNode, s: HubSession, scene: Scene, hot: boolean, opacity: number) {
  const x = label.x + node.x - base.x;
  const y = label.y + node.y - base.y;
  ctx.globalAlpha = opacity;
  if (label.leader) {
    const end = { x: Math.max(x + 2, Math.min(x + label.w - 2, node.x)), y: Math.max(y + 2, Math.min(y + label.h - 2, node.y)) };
    const start = along(node, end, Math.min(1, (node.r + 2) / Math.max(1, distance(node, end))));
    line(ctx, start, end, fade(COLORS[s.status], hot ? 0.72 : 0.24));
  }
  const textX = x + (label.align === 'left' ? 3 : label.align === 'right' ? label.w - 3 : label.w / 2);
  ctx.textAlign = label.align;
  ctx.font = font(scene.size, true);
  ctx.fillStyle = hot ? '#ffffff' : '#d9f6ff';
  ctx.fillText(label.name, textX, y + scene.size);
  if (label.detail) {
    ctx.font = font(scene.detailSize);
    ctx.fillStyle = needsYou(s) ? COLORS[s.status] : s.status === 'working' ? '#8fc4d4' : '#678d9a';
    ctx.fillText(label.detail, textX, y + scene.size + scene.detailSize + 2);
  }
  ctx.globalAlpha = 1;
}

function hoverDetail(ctx: CanvasRenderingContext2D, node: DrawnNode, s: HubSession, scene: Scene, width: number, height: number) {
  if (!node.label || node.label.detail) return;
  ctx.font = font(scene.detailSize);
  const text = fitText(ctx, what(s), Math.min(260, width - 24));
  const w = ctx.measureText(text).width + 12;
  const h = scene.detailSize + 8;
  const box = { x: node.label.x + (node.label.w - w) / 2, y: node.label.y + node.label.h, w, h };
  box.x = Math.min(width - w - 6, Math.max(6, box.x));
  if (box.y + h > height - 35) box.y = node.label.y - h;
  ctx.fillStyle = '#061219';
  ctx.fillRect(box.x, box.y, w, h);
  ctx.strokeStyle = fade(COLORS[s.status], 0.5);
  ctx.lineWidth = 1;
  ctx.strokeRect(box.x, box.y, w, h);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#d9f6ff';
  ctx.fillText(text, box.x + w / 2, box.y + scene.detailSize + 2);
}

function drawWaves(ctx: CanvasRenderingContext2D, anim: Animation, drawn: Map<string, DrawnNode>, scene: Scene) {
  anim.waves = anim.waves.filter((w) => {
    const f = (anim.time - w.at) / 1.5;
    if (f >= 1) return false;
    const node = drawn.get(w.id);
    const at = node ?? (w.id === '' ? scene.center : undefined);
    if (!at || f < 0) return true;
    const base = node ? node.r : scene.hubR;
    for (const [lag, width] of [[0, 2.4], [0.12, 1.2]] as const) {
      const g = f - lag;
      if (g <= 0) continue;
      arc(ctx, at, base + 4 + ease(g) * w.size, 0, TAU, width * (1 - g) + 0.3, fade(w.color, 0.75 * (1 - g) ** 2));
    }
    return true;
  });
}

/** Brackets that turn round the chosen agent. */
function reticle(ctx: CanvasRenderingContext2D, node: DrawnNode, color: string, time: number, reduced: boolean) {
  const r = node.r + 12;
  const spin = reduced ? 0 : time * 0.8;
  glow(ctx, node, r * 2.4, color, 0.2);
  for (let i = 0; i < 4; i++) {
    const a = spin + i * TAU / 4;
    arc(ctx, node, r, a, a + 0.8, 2.2, fade(color, 0.95));
  }
  for (let i = 0; i < 4; i++) {
    const a = -spin * 0.5 + i * TAU / 4 + TAU / 8;
    const p = (d: number): Point => ({ x: node.x + Math.cos(a) * d, y: node.y + Math.sin(a) * d });
    line(ctx, p(r + 5), p(r + 16), fade(color, 0.7), 1.4);
  }
  arc(ctx, node, r + 22, 0, TAU, 1, fade(color, 0.14));
}

/** The light between the chosen agent and its chat: what it writes runs to the chat, what you send runs to it. */
function beam(ctx: CanvasRenderingContext2D, from: Point, to: Point, color: string, anim: Animation, level: number, reduced: boolean, sentAt: number) {
  // It leaves the agent and reaches the chat at a right angle to the chat's edge.
  const across = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);
  const c1 = across ? { x: from.x + (to.x - from.x) * 0.55, y: from.y } : { x: from.x, y: from.y + (to.y - from.y) * 0.55 };
  const c2 = across ? { x: from.x + (to.x - from.x) * 0.45, y: to.y } : { x: to.x, y: from.y + (to.y - from.y) * 0.45 };
  const g = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
  g.addColorStop(0, fade(color, 0.55));
  g.addColorStop(1, fade(HOLO, 0.85));
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, to.x, to.y);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = g;
  ctx.stroke();
  ctx.lineWidth = 6;
  ctx.strokeStyle = fade(HOLO, 0.06);
  ctx.stroke();
  dot(ctx, to, 3, HOLO);
  glow(ctx, to, 16, HOLO, 0.35);
  if (reduced) return;
  const lights = 2 + Math.round(level * 4);
  for (let i = 0; i < lights; i++) {
    const f = (anim.time * (0.35 + level * 0.5) + i / lights) % 1;
    dot(ctx, bezier(from, c1, c2, to, f), 1.8, fade(color, 0.9));
  }
  const sent = anim.time - sentAt;
  if (sent < 1.1) for (let i = 0; i < 9; i++) {
    const f = 1 - ease(sent / 0.9 - i * 0.05);
    if (f <= 0 || f >= 1) continue;
    const q = bezier(from, c1, c2, to, f);
    dot(ctx, q, 7, fade('#ffffff', 0.12));
    dot(ctx, q, 2.6 - i * 0.2, fade('#ffffff', 1 - i * 0.09));
  }
}

interface View {
  width: number;
  height: number;
  dpr: number;
  /** The agents whose chat is open, and where those chats are. */
  marked: string[];
  links: HoloRect[];
  /** Where the agents were in the frame before (the light to the chat is drawn under them). */
  last: Map<string, DrawnNode>;
}

function draw(ctx: CanvasRenderingContext2D, scene: Scene, model: Overview, anim: Animation, view: View, boot: number, dt: number, hot: string | null, reduced: boolean) {
  const { width, height, dpr } = view;
  const share = model.work.length / Math.max(1, model.items.length);
  if (!reduced) {
    anim.spin += dt * (0.12 + share * 0.5);
    anim.ticks -= dt * (0.05 + share * 0.2);
    anim.inner += dt * (0.6 + share * 1.2);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  sky(ctx, anim, width, height, boot, dt, reduced);
  const cam = anim.cam;
  vignette(ctx, toScreen(cam, scene.center), width, height);
  for (const link of view.links) {
    const before = view.last.get(link.id);
    const s = model.byId.get(link.id);
    if (!before || !s) continue;
    const from = toScreen(cam, before);
    const to = anchorOn(link, from);
    if (to) beam(ctx, from, to, COLORS[s.status], anim, s.status === 'working' ? anim.sound.get(s.id)?.level ?? 0.3 : 0, reduced, anim.sent.get(s.id) ?? -10);
  }
  ctx.setTransform(dpr * cam.s, 0, 0, dpr * cam.s, dpr * cam.x, dpr * cam.y);
  const corner = toWorld(cam, { x: 0, y: 0 });
  backdrop(ctx, scene.center, { ...corner, w: width / cam.s, h: height / cam.s }, boot, anim.time, reduced);
  if (scene.hubR) hubCore(ctx, scene.center, scene.hubR, model, anim, boot, share);
  const drawn = new Map<string, DrawnNode>();
  for (const [i, orbit] of scene.orbits.entries()) {
    const lag = Math.min(0.2, i * 0.04);
    const out = ease((boot - 0.18 - lag) / 0.4);
    const origin = along(scene.center, orbit, out);
    const hue = HUES[i % HUES.length];
    orbitRing(ctx, orbit, origin, scene, anim, boot, model, hue);
    if (!orbit.system.core) groupCore(ctx, orbit, origin, anim, boot, hue);
    for (const [j, base] of orbit.nodes.entries()) {
      const opacity = base.core ? out : ease((boot - 0.32 - lag - Math.min(0.12, j * 0.018)) / 0.35);
      if (opacity <= 0.02) continue;
      const s = model.byId.get(base.id)!;
      const was = anim.grow.get(base.id) ?? 0;
      const grown = reduced ? (hot === base.id || view.marked.includes(base.id) ? 1 : 0) : was + ((hot === base.id || view.marked.includes(base.id) ? 1 : 0) - was) * Math.min(1, dt * 9);
      if (grown > 0.001) anim.grow.set(base.id, grown);
      else anim.grow.delete(base.id);
      const node = { ...base, ...along(origin, { x: origin.x + base.x - orbit.x, y: origin.y + base.y - orbit.y }, opacity), r: base.r * (1 + grown * 0.3), origin, opacity };
      drawn.set(node.id, node);
      if (base.core) {
        if (hot === node.id && scene.hubR) line(ctx, along(scene.center, origin, Math.min(1, (scene.hubR + 7) / distance(scene.center, origin))), origin, fade(COLORS[s.status], 0.75), 2);
        continue;
      }
      const start = along(origin, node, Math.min(1, orbit.coreR / Math.max(1, distance(origin, node))));
      const color = COLORS[s.status];
      const gradient = ctx.createLinearGradient(start.x, start.y, node.x, node.y);
      gradient.addColorStop(0, fade(hue, 0.18));
      gradient.addColorStop(1, fade(color, s.status === 'working' ? 0.4 : 0.16));
      line(ctx, start, node, hot === node.id ? fade(color, 0.9) : gradient, hot === node.id ? 2 : 1);
      if (!reduced && s.status === 'working' && Math.random() < dt * (1.2 + (anim.sound.get(s.id)?.level ?? 0) * 3)) {
        anim.particles.push({ from: s.id, progress: 0, speed: 0.6 + Math.random() * 0.5, color });
      }
    }
  }

  if (!reduced) anim.particles = anim.particles.filter((p) => {
    p.progress += dt * p.speed;
    if (p.progress > 1 || !model.byId.has(p.from) || (p.to && !model.byId.has(p.to))) return false;
    const from = drawn.get(p.from);
    const to = p.to ? drawn.get(p.to) : from?.origin;
    if (p.progress >= 0 && from && to) {
      const point = along(from, to, p.progress);
      const r = p.to ? 2.6 : 1.5;
      dot(ctx, point, r * 3, fade(p.color, 0.12));
      dot(ctx, point, r, p.color);
    }
    return true;
  });
  for (const node of drawn.values()) drawNode(ctx, node, model.byId.get(node.id)!, anim, node.id === hot, reduced);
  const labelOpacity = ease((boot - 0.66) / 0.34);
  for (const orbit of scene.orbits) for (const base of orbit.nodes) {
    const node = drawn.get(base.id);
    if (!node || !base.label || !labelOpacity) continue;
    if (view.marked.includes(node.id)) {
      const l = base.label;
      ctx.beginPath();
      ctx.roundRect(l.x + node.x - base.x - 6, l.y + node.y - base.y - 3, l.w + 12, l.h + 6, 4);
      ctx.fillStyle = fade('#03090e', 0.86 * labelOpacity);
      ctx.fill();
    }
    drawLabel(ctx, base.label, node, base, model.byId.get(node.id)!, scene, hot === node.id || view.marked.includes(node.id), labelOpacity);
  }
  drawWaves(ctx, anim, drawn, scene);
  for (const id of view.marked) {
    const node = drawn.get(id);
    if (node) reticle(ctx, node, COLORS[model.byId.get(id)!.status], anim.time, reduced);
  }
  const active = boot >= 1 && hot && !view.marked.includes(hot) ? drawn.get(hot) : undefined;
  if (active) hoverDetail(ctx, active, model.byId.get(active.id)!, scene, width, height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!reduced && boot < 1) {
    const y = height * ease(boot);
    const scan = ctx.createLinearGradient(0, y - 60, 0, y);
    scan.addColorStop(0, fade(HOLO, 0));
    scan.addColorStop(1, fade(HOLO, 0.15));
    ctx.fillStyle = scan;
    ctx.fillRect(0, y - 60, width, 60);
    ctx.fillStyle = fade(HOLO, 0.6);
    ctx.fillRect(0, y, width, 1);
  }
  return drawn;
}

interface MapState {
  model: Overview;
  intro: boolean;
  reduced: boolean;
  anim: Animation;
  drawn: Map<string, DrawnNode>;
  mapHover: string | null;
  panelHover: string | null;
  panelFocus: string | null;
  /** The chats open over the map, where they are (in the order they were opened). */
  holos: HoloRect[];
  /** The width on the right covered by the list. */
  sideW: number;
  /** The user's own zoom and move of the map. */
  zoom: number;
  pan: Point;
}

function layoutKey(model: Overview) {
  // Only geometry and visible map labels invalidate the measured scene.
  return JSON.stringify(model.systems.map((system) => {
    const items = system.core ? [...system.members, system.core] : system.members;
    return [system.name, system.kind, system.core?.id, items.map((s) => [s.id, displayName(s), items.length <= 6 || needsYou(s) ? what(s) : '', s.queue?.length ?? 0])];
  }));
}

function useMap(canvas: RefObject<HTMLCanvasElement | null>, state: RefObject<MapState>) {
  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx) return;
    const map = state.current;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reducedMotion = () => {
      map.reduced = motion.matches;
      if (map.reduced) {
        map.anim.particles = [];
        map.anim.sound.clear();
        map.anim.bootAt = -2;
      }
    };
    reducedMotion();
    motion.addEventListener('change', reducedMotion);

    const offData = hub.onData(({ id, data }) => {
      if (document.visibilityState === 'hidden' || map.reduced || !map.model.byId.has(id)) return;
      const sound = map.anim.sound.get(id) ?? { chars: 0, target: 0, level: 0 };
      sound.chars += data.length;
      map.anim.sound.set(id, sound);
    });
    let width = 0;
    let height = 0;
    let pixelRatio = 0;
    let scene: Scene | undefined;
    let measured: Overview | undefined;
    let key = '';
    let last = 0;
    let rateAt = performance.now();
    let frameId = 0;
    let dirty = true;
    let lastHot: string | null = null;
    let lastView = '';
    let sideW = -1;
    let wasReduced = false;
    const observer = new ResizeObserver(() => { dirty = true; });
    observer.observe(element);

    const frame = (timestamp: number) => {
      if (document.visibilityState === 'hidden') return;
      frameId = requestAnimationFrame(frame);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      let resized = false;
      if (dirty || dpr !== pixelRatio) {
        const bounds = element.getBoundingClientRect();
        resized = width !== bounds.width || height !== bounds.height || pixelRatio !== dpr;
        if (resized) {
          width = bounds.width;
          height = bounds.height;
          pixelRatio = dpr;
          element.width = Math.round(width * dpr);
          element.height = Math.round(height * dpr);
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        dirty = false;
      }
      if (!width || !height) return;
      const anim = map.anim;
      const dt = last ? Math.min(0.05, (timestamp - last) / 1000) : 0;
      last = timestamp;
      anim.time += dt;
      if (timestamp - rateAt >= 1000) {
        for (const [id, sound] of anim.sound) {
          if (!map.model.byId.has(id)) {
            anim.sound.delete(id);
            continue;
          }
          sound.target = Math.min(1, sound.chars / (timestamp - rateAt) * 2.5);
          sound.chars = 0;
        }
        rateAt = timestamp;
      }
      for (const sound of anim.sound.values()) sound.level += (sound.target - sound.level) * Math.min(1, dt * 6);
      for (const [id, when] of anim.flashes) if (anim.time - when > 0.7) anim.flashes.delete(id);

      const changed = measured !== map.model;
      const nextKey = changed ? layoutKey(map.model) : key;
      // Laid out beside the list on the right; the chat, when open, covers more and the view moves instead.
      const mapW = Math.max(200, width - map.sideW);
      if (!scene || resized || nextKey !== key || sideW !== map.sideW) scene = layout(ctx, map.model, mapW, height);
      sideW = map.sideW;
      key = nextKey;
      measured = map.model;
      const hot = map.mapHover ?? map.panelHover ?? map.panelFocus;
      const viewKey = `${map.holos.map((h) => `${h.id}:${h.x},${h.y},${h.w},${h.h}`).join(';')}|${map.zoom}|${map.pan.x}|${map.pan.y}`;
      if (map.reduced && wasReduced && !changed && !resized && hot === lastHot && viewKey === lastView) return;
      lastHot = hot;
      lastView = viewKey;
      wasReduced = map.reduced;
      const boot = !map.intro || map.reduced ? 1 : Math.min(1, (anim.time - anim.bootAt) / 2);
      // The view glides to the user's own zoom and move; the chats float over it, each with its light to its agent.
      const cy = height / 2;
      const zoom = map.zoom * (map.reduced ? 1 : 0.86 + 0.14 * ease(boot));
      const cx = mapW / 2;
      const target: Camera = { s: zoom, x: cx - cx * zoom + map.pan.x, y: cy - cy * zoom + map.pan.y };
      const k = map.reduced || !dt ? 1 : Math.min(1, dt * 4.2);
      const cam = anim.cam;
      cam.s += (target.s - cam.s) * k;
      cam.x += (target.x - cam.x) * k;
      cam.y += (target.y - cam.y) * k;
      const marked = map.holos.map((h) => h.id).filter((id) => map.model.byId.has(id));
      map.drawn = draw(ctx, scene, map.model, anim, { width, height, dpr, marked, links: map.holos, last: map.drawn }, boot, dt, hot, map.reduced);
    };

    const visibility = () => {
      cancelAnimationFrame(frameId);
      last = 0;
      rateAt = performance.now();
      map.anim.sound.clear();
      if (document.visibilityState !== 'hidden') {
        wasReduced = false;
        frameId = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
      offData();
      motion.removeEventListener('change', reducedMotion);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [canvas, state]);
}

function burst(anim: Animation, from: string, to: string, color: string) {
  for (let i = 0; i < 5; i++) anim.particles.push({ from, to, color, progress: -i * 0.08, speed: 0.8 + Math.random() * 0.3 });
}

function recordChanges(map: MapState, next: Overview) {
  const events: { name: string; action: string; time: number }[] = [];
  for (const s of next.items) {
    const previous = map.model.byId.get(s.id);
    if (!previous || previous.status === s.status) continue;
    const manager = s.team?.role === 'worker' ? next.managers.get(s.team.id) : undefined;
    const name = displayName(s);
    const time = s.statusSince;
    const wave = { working: [HOLO, 46], idle: [COLORS.idle, 70], waiting: [COLORS.waiting, 90], error: [COLORS.error, 90] } as Record<string, [string, number]>;
    if (!map.reduced && wave[s.status]) map.anim.waves.push({ id: s.id, color: wave[s.status][0], size: wave[s.status][1], at: map.anim.time });
    if (s.status === 'working') {
      if (manager && s.lastPrompt && previous.lastPrompt !== s.lastPrompt) {
        if (!map.reduced) burst(map.anim, manager, s.id, HOLO);
        events.push({ name: 'Manager', action: `sent ${name} its next task`, time });
      } else events.push({ name, action: 'got a task', time });
    } else if (s.status === 'idle' && previous.status === 'working') {
      map.anim.flashes.set(s.id, map.anim.time);
      if (manager && !map.reduced) burst(map.anim, s.id, manager, COLORS.idle);
      events.push({ name, action: manager ? 'reported back' : 'finished', time });
    } else if (s.status === 'waiting') {
      const reason = firstLine(s.waitingReason, 160);
      const action = !reason ? 'asks for your attention' : /^asks\b/i.test(reason) ? reason[0].toLowerCase() + reason.slice(1) : `asks · ${reason}`;
      events.push({ name, action, time });
    } else if (s.status === 'error') events.push({ name, action: 'stopped with an error', time });
  }
  return events;
}

interface PanelProps {
  model: Overview;
  now: number;
  hot: string | null;
  map: RefObject<MapState>;
  select: (id: string) => void;
}

const WhoDoesWhat = memo(function WhoDoesWhat({ model, now, hot, map, select }: PanelProps) {
  const button = (s: HubSession) => ({
    onClick: () => select(s.id),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      select(s.id);
    },
    onPointerEnter: () => { map.current.panelHover = s.id; },
    onPointerLeave: () => { map.current.panelHover = null; },
    onFocus: () => { map.current.panelFocus = s.id; },
    onBlur: () => { map.current.panelFocus = null; },
  });
  const row = (s: HubSession) => {
    const detail = needsYou(s) ? s.waitingReason || what(s) : what(s);
    const where = model.locations.get(s.id);
    // What it last said, so you see where it is without opening it.
    const said = firstLine(s.lastAssistant, 150);
    return (
      <button key={s.id} type="button" className={`overview-row ${s.status}${hot === s.id ? ' hot' : ''}`} {...button(s)} title={`${detail} · ${where}`}>
        <span className="overview-name">{displayName(s)}</span>
        <span className="overview-duration">{duration(s.statusSince, now)}</span>
        <span className="overview-activity">{detail} <em>· {where}</em></span>
        {said && <span className="overview-said">{said}</span>}
      </button>
    );
  };
  return (
    <>
      <h2 id="overview-panel-title">Who does what</h2>
      <div className="overview-summary">{model.items.length} open · {model.work.length} at work · {model.waiting.length} need you · {model.ready.length} ready</div>
      {!!model.waiting.length && <><h3 className="waiting"><i />Needs you</h3>{model.waiting.map(row)}</>}
      <h3 className="working"><i />At work</h3>
      {model.work.length ? model.work.map(row) : <div className="overview-summary">Nobody right now.</div>}
      <h3 className="idle"><i />Ready</h3>
      <div className="overview-chips">
        {model.ready.map((s) => (
          <button key={s.id} type="button" className={`overview-chip${hot === s.id ? ' hot' : ''}`} {...button(s)} title={model.locations.get(s.id)}>{displayName(s)}</button>
        ))}
      </div>
    </>
  );
}, (before, after) => {
  if (before.now !== after.now || before.hot !== after.hot || before.model.items.length !== after.model.items.length) return false;
  return (['waiting', 'work', 'ready'] as const).every((key) => {
    const items = before.model[key];
    const next = after.model[key];
    return items.length === next.length && items.every((s, i) => {
      const t = next[i];
      return s.id === t.id && s.status === t.status && s.statusSince === t.statusSince && displayName(s) === displayName(t)
        && s.activity === t.activity && s.waitingReason === t.waitingReason && s.lastAssistant === t.lastAssistant && before.model.locations.get(s.id) === after.model.locations.get(t.id);
    });
  });
});

const noSize = () => {};
const HOLO_MIN = { w: 380, h: 280 };
/** Chats open over the map at once; opening one more closes the one used least recently. */
const MAX_HOLOS = 4;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function until(ms: number) {
  const mins = Math.max(1, Math.round(ms / 60_000));
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
}

interface Holo extends HoloRect {
  /** Stacking: the one used last is in front. */
  z: number;
  /** Where it opened from (its agent on the map), for the way it opens. */
  ox: number;
  oy: number;
  /** Folded to its title bar. */
  folded: boolean;
}

interface HoloProps {
  holo: Holo;
  s: HubSession;
  where: string;
  now: number;
  front: boolean;
  /** The size of the overview, to keep the chat inside it. */
  area: () => { w: number; h: number };
  onFront: () => void;
  onChange: (patch: Partial<Holo>) => void;
  onStep: (by: number) => void;
  onOpen: () => void;
  /** It is in a window of its own (Open shows that window). */
  inWindow: boolean;
  /** Moves it to a window of its own. */
  onWindow?: () => void;
  onClose: () => void;
  onSent: () => void;
}

const Icon = ({ d, size = 14 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true">
    <path d={d} stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The message for an agent in the Overview, typed or spoken. */
function HoloSend({ s, message, setNote, held, onSent }: { s: HubSession; message: ReturnType<typeof useUnsent>; setNote: (t: string) => void; held: boolean; onSent: () => void }) {
  const { text, setText, sending } = message;
  const box = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictationState();
  const speaking = useDictating(box);
  const [busy, setBusy] = useState(false);
  // Closed, folded or on another agent while it listens: the words must not go to that one.
  useDictationEnds();
  const send = async () => {
    const el = box.current;
    if (busy || sending || !el || (!text.trim() && !speaking)) return;
    setBusy(true);
    try {
      // Still speaking: the last words belong to the message as well.
      await finishDictating(el);
      if (!el.isConnected || !(await message.send((t) => hub.queueAdd(s.id, { text: t })))) return;
      setNote(s.status === 'idle' && !held ? 'Sent.' : 'Lined up: it goes in when the agent is ready for it.');
      onSent();
    } catch (e) {
      setNote(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const speak = () => {
    if (!dictation?.ready) return setNote('Voice dictation is not set up yet: Settings → Voice dictation.');
    setNote('');
    dictateInto(box.current);
  };
  const label = speaking === 'recording' ? 'Stop dictating' : speaking === 'starting' ? 'Opening the microphone…' : speaking === 'working' ? 'Writing it…' : 'Dictate';
  return (
    <>
    <UnsentFailed message={message} how={(t) => hub.queueAdd(s.id, { text: t })} />
    <form
      className="ov-send"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <textarea
        ref={box}
        rows={2}
        value={text}
        placeholder={`Message ${displayName(s)}`}
        aria-label={`Message to ${displayName(s)}`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <button
        type="button"
        className={`ov-mic ${speaking ?? ''}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={speak}
        disabled={busy || speaking === 'working'}
        aria-label={label}
        aria-pressed={speaking === 'recording'}
        title={speaking ? label : dictation?.ready ? `Speak instead of typing (${dictation.hotkey})` : 'Set it up in Settings → Voice dictation'}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" fill={speaking === 'recording' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
          <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>
      <button type="submit" disabled={busy || !!sending || (!text.trim() && speaking !== 'recording')}>
        {sending ? 'Sending…' : 'Send'}
      </button>
    </form>
    </>
  );
}

/**
 * An agent's chat, opened over the map like a hologram: it unfolds from the agent, a light runs between them, and it
 * can be moved, resized and folded. Its terminal is live; you can type in it or send a message below.
 */
function HoloWindow({ holo, s, where, now, front, area, onFront, onChange, onStep, onOpen, inWindow, onWindow, onClose, onSent }: HoloProps) {
  const message = useUnsent(`overview:${s.id}`);
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [s.id]);
  const held = !!s.queuePaused && !!s.queue?.length;
  const lined = s.queue?.length ?? 0;
  const state = needsYou(s) ? s.waitingReason || what(s) : what(s);

  // Moved by its title bar and resized by its corner, always kept where it can be reached.
  const drag = (e: ReactPointerEvent<HTMLElement>, kind: 'move' | 'size') => {
    if (e.button !== 0) return;
    if (kind === 'move' && (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    onFront();
    const el = e.currentTarget;
    const p0 = { x: e.clientX, y: e.clientY };
    const h0 = { ...holo };
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const { w, h } = area();
      const dx = ev.clientX - p0.x;
      const dy = ev.clientY - p0.y;
      if (kind === 'move') onChange({ x: Math.round(clamp(h0.x + dx, 120 - h0.w, w - 120)), y: Math.round(clamp(h0.y + dy, 4, h - 44)) });
      else onChange({ w: Math.round(clamp(h0.w + dx, HOLO_MIN.w, w - h0.x - 4)), h: Math.round(clamp(h0.h + dy, HOLO_MIN.h, h - h0.y - 4)) });
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  return (
    <section
      className={`holo ${s.status}${front ? ' front' : ''}${holo.folded ? ' folded' : ''}`}
      style={{ left: holo.x, top: holo.y, width: holo.w, height: holo.folded ? undefined : holo.h, zIndex: 10 + holo.z, '--ox': `${holo.ox - holo.x}px`, '--oy': `${holo.oy - holo.y}px` } as CSSProperties}
      aria-label={`Chat with ${displayName(s)}`}
      onPointerDownCapture={onFront}
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        onStep(e.key === 'ArrowUp' ? -1 : 1);
      }}
    >
      <i className="holo-corner tl" aria-hidden="true" />
      <i className="holo-corner tr" aria-hidden="true" />
      <i className="holo-corner bl" aria-hidden="true" />
      <i className="holo-corner br" aria-hidden="true" />
      <div className="holo-sweep" aria-hidden="true" />
      <header
        className="holo-head"
        onPointerDown={(e) => drag(e, 'move')}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) onChange({ folded: !holo.folded });
        }}
      >
        <span className="holo-sigil">
          <AgentBadge agent={s.agent} compact />
        </span>
        <div className="holo-title">
          <h3>{displayName(s)}</h3>
          <span>
            <i className="holo-dot" />
            {holo.folded ? state : where}
          </span>
        </div>
        <div className="holo-tools">
          <button type="button" onClick={() => onStep(-1)} title="Previous agent (Alt+Up)" aria-label="Previous agent">
            <Icon d="M3.5 8.5 7 5l3.5 3.5" />
          </button>
          <button type="button" onClick={() => onStep(1)} title="Next agent (Alt+Down)" aria-label="Next agent">
            <Icon d="M3.5 5.5 7 9l3.5-3.5" />
          </button>
          <button type="button" onClick={() => onChange({ folded: !holo.folded })} title={holo.folded ? 'Unfold' : 'Fold to its title'} aria-label={holo.folded ? 'Unfold' : 'Fold'}>
            <Icon d={holo.folded ? 'M3 4.5h8v6H3z' : 'M3.5 9.5h7'} />
          </button>
          <button type="button" onClick={onOpen} title={inWindow ? 'Show the window it is in' : 'Open it in the main window'} aria-label="Open">
            <Icon d="M2.5 3.5h9v7h-9zM2.5 5.5h9" />
          </button>
          {onWindow && (
            <button type="button" onClick={onWindow} title="Move it to a window of its own (for another screen)" aria-label="Move to a new window">
              <Icon d="M2.5 5.5v6h6M5.5 2.5h6v6h-6z" />
            </button>
          )}
          <button type="button" className="holo-x" onClick={onClose} title="Close this chat here (the agent keeps working)" aria-label="Close the chat">
            <Icon d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
          </button>
        </div>
      </header>
      {!holo.folded && (
        <>
          <div className="holo-state">
            <i />
            <span className="holo-what">{state}</span>
            <span className="holo-since">{duration(s.statusSince, now)}</span>
          </div>
          <div className="ov-term holo-term">
            <TerminalPane key={s.id} id={s.id} visible focused={false} fontSize={12} gpu={false} onSize={noSize} />
          </div>
          {s.status === 'waiting' && <div className="ov-chat-ask">It asks you something: answer in its terminal above.</div>}
          {held && (
            <div className="ov-chat-ask">
              Its messages are held{s.queueNote ? `: ${s.queueNote}` : '.'}
              <button type="button" onClick={() => void hub.queuePause(s.id, false).catch((e) => setNote(errorText(e)))}>
                Send them
              </button>
            </div>
          )}
          <HoloSend key={s.id} s={s} message={message} setNote={setNote} held={held} onSent={onSent} />
          <div className="ov-chat-note">{note || message.error || (lined ? `${lined} ${lined === 1 ? 'message' : 'messages'} lined up for it.` : 'Enter sends. You can also type in its terminal.')}</div>
          <div className="holo-grip" onPointerDown={(e) => drag(e, 'size')} aria-hidden="true" />
        </>
      )}
    </section>
  );
}

/** What else needs an eye: servers agents ask for, approved times (maintenance), the next scheduled tasks, monitoring. */
function Hud({ now, sessions, onSelect }: { now: number; sessions: HubSession[]; onSelect: (id: string) => void }) {
  const checks = useCrossChecks().filter((c) => c.status === 'checking' || c.status === 'failed');
  const [access, setAccess] = useState<AccessState | null>(null);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [imon, setImon] = useState<IMonitoringState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void hub.accessNow().then(setAccess).catch(() => {});
    void hub.schedules().then(setSchedules).catch(() => {});
    void hub.imonitoring().then(setImon).catch(() => {});
    const offs = [
      hub.onAccess((st) => setAccess((prev) => (st.entries === undefined ? { ...st, entries: prev?.entries ?? null } : st))),
      hub.onSchedules(setSchedules),
      hub.onIMonitoring(setImon),
    ];
    return () => offs.forEach((off) => off());
  }, []);
  const decide = (id: string, choice: AccessChoice) => {
    setBusy(id);
    setError('');
    void hub
      // Here a server that is not on the agent's list is never added to it: only what is allowed now.
      .accessDecide(id, choice, false)
      .then(setAccess)
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(null));
  };
  const serverName = (g: AccessTimeGrant, id: string) =>
    access?.entries?.find((e) => e.id === id)?.name ?? g.snapshots?.find((x) => x.serverId === id)?.serverName ?? 'A server';
  const pending = access?.pending ?? [];
  const times = (access?.timeGrants ?? []).filter((g) => g.end > now).sort((a, b) => a.start - b.start);
  const next = schedules
    .filter((x) => x.enabled && x.nextRun && x.nextRun > now && x.nextRun - now < 24 * 3600_000)
    .sort((a, b) => (a.nextRun ?? 0) - (b.nextRun ?? 0))
    .slice(0, 4);
  const watching = (imon?.connections ?? []).filter((c) => c.watch?.on || c.error);
  if (!pending.length && !times.length && !next.length && !watching.length && !checks.length) return null;
  return (
    <div className="hud">
      {pending.length > 0 && (
        <section className="hud-card ask" aria-label="Servers agents ask for">
          <h3>
            <i />
            {pending.length === 1 ? 'An agent asks for a server' : `${pending.length} requests for servers`}
          </h3>
          {pending.map((r) => (
            <div className="hud-req" key={r.id}>
              <div className="hud-who">
                <b>{r.instance}</b> on <b>{r.entryName}</b> <em>{r.host}</em>
                <span>{r.kind === 'ps' ? 'PowerShell' : r.kind === 'api' ? 'web API' : 'SSH'}</span>
              </div>
              <pre className="hud-cmd" tabIndex={0}>{visible(r.detail)}</pre>
              {r.detail.split('\n').length > 4 && <div className="hud-note">{r.detail.split('\n').length} lines: scroll to read all of it.</div>}
              {r.exact && <div className="hud-note">Results of other workflow steps are in it: only this exact command can be allowed.</div>}
              {r.notReadOnly && <div className="hud-note">Not only reading: {r.notReadOnly}</div>}
              {r.unlisted && <div className="hud-note">This server is not on the agent's list. Allowing it here does not add it.</div>}
              <div className="hud-actions">
                <button type="button" disabled={busy === r.id} onClick={() => decide(r.id, 'once')}>
                  Allow once
                </button>
                {!r.exact && (
                  <button type="button" disabled={busy === r.id} onClick={() => decide(r.id, '30m')}>
                    Allow 30 min
                  </button>
                )}
                <button type="button" className="deny" disabled={busy === r.id} onClick={() => decide(r.id, 'deny')}>
                  Deny
                </button>
              </div>
            </div>
          ))}
          {error && <div className="hud-note bad">{error}</div>}
        </section>
      )}
      {checks.length > 0 && (
        <section className={`hud-card${checks.some((c) => c.status === 'failed') ? ' xc-bad' : ''}`} aria-label="Cross-check">
          <h3>
            <i className="xc" />
            Cross-check
          </h3>
          {checks.map((c) => {
            const a = sessions.find((x) => x.id === c.author);
            return (
              <div className="hud-line col" key={c.author}>
                <button type="button" className="hud-link truncate" onClick={() => onSelect(c.reviewer ?? c.author)}>
                  {a ? displayName(a) : 'A chat'}
                </button>
                <span className={c.status === 'failed' ? 'bad' : 'dim'}>
                  {c.status === 'failed' ? `Problems found before ${c.what}; being fixed` : c.ask ? c.ask.text : `${c.by || AGENT_LABEL[asAgent(c.reviewerAgent)]} checks it before ${c.what}`}
                </span>
                <span className="hud-actions">
                  {c.ask && (c.options ?? []).filter((o) => o.id !== 'anyway').map((o) => (
                    <button key={o.id} type="button" onClick={() => void hub.crossCheckChoose(c.author, c.ref, o.id).catch(() => {})}>
                      {o.label}
                    </button>
                  ))}
                  <button type="button" onClick={() => void hub.crossCheckAnyway(c.author, c.ref).catch(() => {})}>
                    Push anyway
                  </button>
                </span>
              </div>
            );
          })}
        </section>
      )}
      {times.length > 0 && (
        <section className="hud-card" aria-label="Approved times">
          <h3>
            <i className="time" />
            Approved times
          </h3>
          {times.map((g) => {
            const on = now >= g.start;
            const share = on ? Math.min(1, (now - g.start) / Math.max(1, g.end - g.start)) : 0;
            const made = g.taken?.length ?? 0;
            const snaps = g.snapOff ? 'Snapshots off' : g.snapshots?.length ? `Snapshots: ${made} of ${g.snapshots.length} made` : 'No snapshot';
            return (
              <div className={`hud-time${on ? ' on' : ''}`} key={g.id}>
                <svg className="hud-ring" width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
                  <circle cx="17" cy="17" r="14" className="track" />
                  <circle cx="17" cy="17" r="14" className="fill" style={{ strokeDasharray: `${(share * 88).toFixed(1)} 88` }} />
                </svg>
                <div className="hud-time-text">
                  <b>{g.scheduleName || 'Changes allowed'}</b>
                  <span>{g.entryIds.map((id) => serverName(g, id)).join(', ')}</span>
                  <span>
                    {clock(g.start)} to {clock(g.end)} · {on ? `${until(g.end - now)} left` : `starts in ${until(g.start - now)}`}
                  </span>
                  <span className="dim">{snaps}</span>
                </div>
              </div>
            );
          })}
        </section>
      )}
      {next.length > 0 && (
        <section className="hud-card" aria-label="Scheduled next">
          <h3>
            <i className="next" />
            Scheduled next
          </h3>
          {next.map((x) => (
            <div className="hud-line" key={x.id}>
              <span className="truncate">{x.name}</span>
              <span className="dim">
                {clock(x.nextRun!)} · in {until(x.nextRun! - now)}
              </span>
            </div>
          ))}
        </section>
      )}
      {watching.length > 0 && (
        <section className="hud-card" aria-label="Monitoring">
          <h3>
            <i className="watch" />
            Monitoring
          </h3>
          {watching.map((c) => (
            <div className="hud-line col" key={c.id}>
              <span className="truncate">{c.name}</span>
              <span className={c.error ? 'bad' : 'dim'}>
                {c.error || c.watchNote || 'Watching for new problems'}
                {c.watchedAt ? ` · checked ${now - c.watchedAt < 60_000 ? 'just now' : `${duration(c.watchedAt, now)} ago`}` : ''}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

interface OverviewProps {
  sessions: HubSession[];
  teams: Team[];
  intro: boolean;
  onSelect: (id: string) => void;
  onClose?: () => void;
  /** In a window of its own (e.g. on another screen) instead of over the main window. */
  wall?: boolean;
  /** Opens the overview in a window of its own. */
  onPopOut?: () => void;
}

export function OverviewModal({ sessions, teams, intro, onSelect, onClose, wall = false, onPopOut }: OverviewProps) {
  const model = useMemo(() => organize(sessions, teams), [sessions, teams]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const pointer = useRef<Point>({ x: 0, y: 0 });
  const [holos, setHolos] = useState<Holo[]>([]);
  const holosRef = useRef(holos);
  holosRef.current = holos;
  const [detached, setDetached] = useState<Record<string, number>>({});
  useEffect(() => {
    void hub
      .detached()
      .then(setDetached)
      .catch(() => {});
    return hub.onDetached(setDetached);
  }, []);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const knownWorkers = useRef(new Set(sessions.filter((s) => s.team?.role === 'worker').map((s) => s.id)));
  const map = useRef<MapState>({
    model, intro, reduced: false, drawn: new Map(), mapHover: null, panelHover: null, panelFocus: null,
    holos: [], sideW: 0, zoom: 1, pan: { x: 0, y: 0 },
    anim: {
      time: 0, bootAt: intro ? 0 : -2, spin: 0, ticks: 0, inner: 0, sound: new Map(), flashes: new Map(), particles: [],
      waves: [], stars: makeStars(), grow: new Map(), cam: { s: 1, x: 0, y: 0 }, sent: new Map(),
    },
  });
  // The map draws a light from each agent to its chat.
  useLayoutEffect(() => {
    map.current.holos = holos.map((h) => ({ id: h.id, x: h.x, y: h.y, w: h.w, h: h.folded ? 46 : h.h }));
  }, [holos]);
  const area = useCallback(() => {
    const r = surface.current?.getBoundingClientRect();
    return { w: (r?.width ?? 1200) - map.current.sideW, h: r?.height ?? 800 };
  }, []);

  /** Opens an agent's chat over the map, unfolding from the agent, near it but not over it; or brings it to the front. */
  const open = useCallback(
    (id: string) => {
      setHolos((list) => {
        const top = Math.max(0, ...list.map((h) => h.z)) + 1;
        if (list.some((h) => h.id === id)) return list.map((h) => (h.id === id ? { ...h, z: top, folded: false } : h));
        const { w: W, h: H } = area();
        const w = Math.round(clamp(W * 0.4, HOLO_MIN.w, 680));
        const h = Math.round(clamp(H * 0.6, HOLO_MIN.h, 580));
        const cam = map.current.anim.cam;
        const node = map.current.drawn.get(id);
        const o = node ? toScreen(cam, node) : { x: W / 2, y: H / 2 };
        // The other agents on the map: a chat goes where it hides as few of them as it can.
        const others = [...map.current.drawn.values()].filter((n) => n.id !== id).map((n) => toScreen(cam, n));
        const hides = (p: Point) => others.filter((q) => q.x > p.x - 30 && q.x < p.x + w + 30 && q.y > p.y - 30 && q.y < p.y + h + 30).length;
        const y0 = 58;
        const slots: Point[] = [
          { x: W - w - 18, y: y0 },
          { x: 18, y: y0 },
          { x: W - w - 18, y: Math.max(y0, H - h - 18) },
          { x: 18, y: Math.max(y0, H - h - 18) },
          { x: Math.round((W - w) / 2), y: y0 },
        ];
        const covers = (p: Point) => o.x > p.x - 24 && o.x < p.x + w + 24 && o.y > p.y - 24 && o.y < p.y + h + 24;
        const free = slots.filter((p) => !list.some((other) => intersects({ ...p, w, h }, other)));
        const centre = (p: Point) => ({ x: p.x + w / 2, y: p.y + h / 2 });
        const fallback = slots[list.length % 4];
        const pick = (free.length ? free : slots)
          .filter((p) => !covers(p))
          .sort((a, b) => hides(a) - hides(b) || distance(centre(a), o) - distance(centre(b), o))[0] ?? {
          x: fallback.x + 24 * (list.length % 3),
          y: fallback.y + 24 * (list.length % 3),
        };
        let next = [...list, { id, x: Math.round(pick.x), y: Math.round(pick.y), w, h, z: top, ox: o.x, oy: o.y, folded: false }];
        if (next.length > MAX_HOLOS) {
          const least = next.reduce((a, b) => (b.z < a.z ? b : a));
          next = next.filter((x) => x !== least);
        }
        if (!map.current.reduced) map.current.anim.waves.push({ id, color: HOLO, size: 46, at: map.current.anim.time });
        return next;
      });
    },
    [area],
  );
  const close = useCallback((id: string) => {
    setHolos((list) => list.filter((h) => h.id !== id));
    canvas.current?.focus();
  }, []);
  const change = useCallback((id: string, patch: Partial<Holo>) => setHolos((list) => list.map((h) => (h.id === id ? { ...h, ...patch } : h))), []);
  const toFront = useCallback((id: string) => {
    setHolos((list) => {
      const top = Math.max(0, ...list.map((h) => h.z));
      const me = list.find((h) => h.id === id);
      if (!me || me.z === top) return list;
      return list.map((h) => (h.id === id ? { ...h, z: top + 1 } : h));
    });
  }, []);

  const [now, setNow] = useState(Date.now);
  const [hot, setHot] = useState<string | null>(null);
  const [events, setEvents] = useState<ReturnType<typeof recordChanges>>([]);
  const hovered = hot ? model.byId.get(hot) : undefined;
  // Resting on an agent a moment shows a small live look at its chat; a click opens the chat itself.
  const [peek, setPeek] = useState<string | null>(null);
  useEffect(() => {
    if (!hot || holos.some((h) => h.id === hot)) {
      setPeek(null);
      return;
    }
    const t = setTimeout(() => setPeek(hot), 380);
    return () => clearTimeout(t);
  }, [hot, holos]);
  const peekS = peek && peek === hot ? model.byId.get(peek) : undefined;
  const peekAt = (() => {
    const node = peekS ? map.current.drawn.get(peekS.id) : undefined;
    const el = canvas.current;
    if (!node || !el) return null;
    const p = toScreen(map.current.anim.cam, node);
    // Room up to the list on the right (the map may or may not run under it).
    const panel = el.parentElement?.querySelector('.overview-panel');
    const W = panel ? panel.getBoundingClientRect().left - el.getBoundingClientRect().left : el.clientWidth - map.current.sideW;
    const H = el.clientHeight;
    const w = Math.min(540, W - 16);
    const h = 300;
    const gap = node.r * map.current.anim.cam.s + 24;
    // Beside the agent where there is room, else above or below it: never over it.
    if (p.x + gap + w <= W - 8) return { left: p.x + gap, top: clamp(p.y - 70, 8, Math.max(8, H - h - 8)), w };
    if (p.x - gap - w >= 8) return { left: p.x - gap - w, top: clamp(p.y - 70, 8, Math.max(8, H - h - 8)), w };
    const left = clamp(p.x - w / 2, 8, Math.max(8, W - w - 8));
    return { left, top: p.y + gap + h <= H - 8 ? p.y + gap : Math.max(8, p.y - gap - h), w };
  })();

  useLayoutEffect(() => {
    const state = map.current;
    state.intro = intro;
    if (state.model === model) return;
    // Accepting a plan is the only path that creates new worker IDs. Reopening one keeps its ID.
    const planStarted = model.items.some((s) => s.team?.role === 'worker' && !knownWorkers.current.has(s.id));
    for (const s of sessions) if (s.team?.role === 'worker') knownWorkers.current.add(s.id);
    if (planStarted && intro && !state.reduced) {
      state.anim.bootAt = state.anim.time;
      state.anim.particles = [];
    }
    const changes = recordChanges(state, model);
    if (changes.length) setEvents((old) => [...changes, ...old].sort((a, b) => b.time - a.time).slice(0, 5));
    state.model = model;
    if (state.mapHover && !model.byId.has(state.mapHover)) {
      state.mapHover = null;
      setHot(null);
    }
    if (state.panelFocus && !model.byId.has(state.panelFocus)) state.panelFocus = null;
    if (state.panelHover && !model.byId.has(state.panelHover)) state.panelHover = null;
    // A chat whose agent closed goes with it.
    if (holosRef.current.some((h) => !model.byId.has(h.id))) setHolos((list) => list.filter((h) => model.byId.has(h.id)));
  }, [sessions, model, intro]);

  useMap(canvas, map);
  // The list on the right keeps its part of the window; the map is laid out beside it.
  useLayoutEffect(() => {
    const panel = surface.current?.querySelector<HTMLElement>('.overview-panel');
    if (!panel) return;
    const ro = new ResizeObserver(() => {
      map.current.sideW = panel.offsetWidth;
    });
    ro.observe(panel);
    map.current.sideW = panel.offsetWidth;
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    canvas.current?.focus();
    let timer: ReturnType<typeof setInterval> | undefined;
    const visibility = () => {
      clearInterval(timer);
      if (document.visibilityState === 'hidden') return;
      setNow(Date.now());
      timer = setInterval(() => setNow(Date.now()), 1000);
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  const placeTooltip = useCallback(() => {
    const el = tooltip.current;
    const surfaceEl = canvas.current;
    if (!el || !surfaceEl) return;
    const { x, y } = pointer.current;
    el.style.left = `${Math.max(8, Math.min(x + 18, surfaceEl.clientWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y + 12, surfaceEl.clientHeight - el.offsetHeight - 8))}px`;
  }, []);
  useLayoutEffect(placeTooltip, [placeTooltip, hovered, now]);

  const findNode = (e: MouseEvent<HTMLCanvasElement>) => {
    const { left, top } = e.currentTarget.getBoundingClientRect();
    const p = { x: e.clientX - left, y: e.clientY - top };
    pointer.current = p;
    const cam = map.current.anim.cam;
    const w = toWorld(cam, p);
    let best: string | null = null;
    let nearest = Infinity;
    for (const node of map.current.drawn.values()) {
      if (node.opacity < 0.7 || !map.current.model.byId.has(node.id)) continue;
      const d = distance(w, node);
      if (d < nearest && d <= node.r + 7 / cam.s) {
        best = node.id;
        nearest = d;
      }
    }
    return best;
  };
  const updateHover = (id: string | null) => {
    if (map.current.mapHover === id) return;
    map.current.mapHover = id;
    setHot(id);
  };

  const order = [...model.waiting, ...model.work, ...model.ready, ...model.items.filter((s) => !needsYou(s) && s.status !== 'working' && s.status !== 'idle')];
  /** The chat shows the next (or previous) agent that has no chat open here yet. */
  const step = (id: string, by: number) => {
    if (!order.length) return;
    const start = order.findIndex((s) => s.id === id);
    for (let k = 1; k < order.length; k++) {
      const next = order[(((start + by * k) % order.length) + order.length) % order.length];
      if (next.id === id || holos.some((h) => h.id === next.id)) continue;
      setHolos((list) => list.map((h) => (h.id === id ? { ...h, id: next.id } : h)));
      return;
    }
  };
  /** Esc in an agent's terminal is the agent's (it stops what it does); otherwise it closes the chat in front first. */
  const onEscape = (e: globalThis.KeyboardEvent) => {
    if ((e.target as HTMLElement | null)?.closest?.('.ov-term')) return true;
    const list = holosRef.current;
    if (list.length) {
      close(list.reduce((a, b) => (b.z > a.z ? b : a)).id);
      return true;
    }
    return false;
  };
  const escRef = useRef(onEscape);
  escRef.current = onEscape;
  // In a window of its own there is nothing to close but the chats.
  useEffect(() => {
    if (!wall) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') escRef.current(e);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [wall]);
  // Zoomed round the pointer: the point under it stays where it is.
  const onWheel = (e: WheelEvent<HTMLCanvasElement>) => {
    const m = map.current;
    const { left, top } = e.currentTarget.getBoundingClientRect();
    const p = { x: e.clientX - left, y: e.clientY - top };
    const next = Math.min(3, Math.max(0.45, m.zoom * Math.exp(-e.deltaY * 0.0013)));
    const cam = m.anim.cam;
    const w = toWorld(cam, p);
    const cx = Math.max(200, e.currentTarget.clientWidth - m.sideW) / 2;
    const cy = e.currentTarget.clientHeight / 2;
    m.pan = { x: p.x - w.x * next - (cx - cx * next), y: p.y - w.y * next - (cy - cy * next) };
    m.zoom = next;
  };
  const front = holos.length ? holos.reduce((a, b) => (b.z > a.z ? b : a)).id : null;

  const body = (
    <div className="overview-surface" ref={surface}>
      <div className="overview-map">
        <canvas
          ref={canvas}
          tabIndex={-1}
          aria-label="Map of open instances"
          className={`${hovered ? 'hot' : ''}${drag.current?.moved ? ' moving' : ''}`}
          onMouseDown={(e) => {
            if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY, moved: false };
          }}
          onMouseMove={(e) => {
            const d = drag.current;
            if (d && e.buttons & 1) {
              const dx = e.clientX - d.x;
              const dy = e.clientY - d.y;
              if (d.moved || Math.hypot(dx, dy) > 4) {
                d.moved = true;
                map.current.pan = { x: map.current.pan.x + dx, y: map.current.pan.y + dy };
                d.x = e.clientX;
                d.y = e.clientY;
                e.currentTarget.classList.add('moving');
                updateHover(null);
                return;
              }
            }
            updateHover(findNode(e));
            placeTooltip();
          }}
          onMouseUp={(e) => e.currentTarget.classList.remove('moving')}
          onMouseLeave={() => {
            updateHover(null);
            drag.current = null;
          }}
          onClick={(e) => {
            const moved = drag.current?.moved;
            drag.current = null;
            if (moved) return;
            const id = findNode(e);
            if (id) open(id);
          }}
          onDoubleClick={(e) => {
            if (findNode(e)) return;
            map.current.zoom = 1;
            map.current.pan = { x: 0, y: 0 };
          }}
          onWheel={onWheel}
        />
        <div className="overview-clock" aria-hidden="true">
          {new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </div>
        {!model.items.length && <p className="overview-empty">Nothing is open. Start an instance to see it here.</p>}
        {!!events.length && (
          <div className="overview-events" aria-label="Recent events">
            {events.map((event, i) => (
              <div key={`${event.time}-${i}`} style={{ opacity: 1 - i * 0.17 }}>
                <b>{event.name}</b> {event.action}
              </div>
            ))}
          </div>
        )}
        {!holos.length && (
          <div className="overview-hint">
            Click an agent to open its chat here · Scroll to zoom, drag to move, double-click to see all · {wall ? 'Esc closes the chat in front' : 'Esc closes'}
          </div>
        )}
        {peekS && peekAt && (
          <div className={`ov-peek s-${peekS.status}`} style={{ left: peekAt.left, top: peekAt.top, width: peekAt.w }} aria-hidden="true">
            <div className="ov-peek-head">
              <AgentBadge agent={peekS.agent} compact />
              <b className="truncate">{displayName(peekS)}</b>
              <span className="ov-peek-state">
                <i />
                {needsYou(peekS) ? 'Needs you' : what(peekS)} · {duration(peekS.statusSince, now)}
              </span>
            </div>
            {peekS.lastAssistant && <div className="ov-peek-said">{firstLine(peekS.lastAssistant, 220)}</div>}
            {peekS.managed && peekS.alive ? (
              <div className="ov-peek-term">
                <TerminalPane key={peekS.id} id={peekS.id} visible focused={false} fontSize={11} gpu={false} onSize={noSize} mirror tail />
              </div>
            ) : (
              <div className="ov-peek-off">{peekS.managed ? 'Closed. Its conversation is saved.' : 'Running outside iAgentHub.'}</div>
            )}
            <div className="ov-peek-foot">Click to open its chat</div>
          </div>
        )}
        {hovered && peek !== hovered.id && (
          <div className="overview-tip" ref={tooltip} role="tooltip">
            <b>{displayName(hovered)}</b> · {AGENT_LABEL[asAgent(hovered.agent)]}
            <br />
            {model.locations.get(hovered.id)}
            <br />
            {needsYou(hovered) ? hovered.waitingReason || what(hovered) : what(hovered)} · {duration(hovered.statusSince, now)}
            {hovered.lastAssistant && <span className="overview-tip-said">{firstLine(hovered.lastAssistant, 260)}</span>}
            <span className="overview-tip-act">{holos.some((h) => h.id === hovered.id) ? 'Click to bring its chat to the front' : 'Click to open its chat'}</span>
          </div>
        )}
      </div>
      <aside className="overview-panel" aria-labelledby="overview-panel-title">
        {onPopOut && (
          <button type="button" className="ov-popout" onClick={onPopOut} title="The overview in a window of its own, on another screen when there is one">
            <Icon d="M2.5 5.5v6h6M5.5 2.5h6v6h-6z" size={13} />
            Open on another screen
          </button>
        )}
        <Hud now={now} sessions={sessions} onSelect={(id) => open(id)} />
        <WhoDoesWhat model={model} now={now} hot={hot} map={map} select={open} />
      </aside>
      {holos.map((h) => {
        const s = model.byId.get(h.id);
        if (!s) return null;
        const inWindow = detached[h.id] !== undefined;
        return (
          <HoloWindow
            key={h.id}
            holo={h}
            s={s}
            where={model.locations.get(h.id) ?? ''}
            now={now}
            front={front === h.id}
            area={area}
            inWindow={inWindow}
            onFront={() => toFront(h.id)}
            onChange={(p) => change(h.id, p)}
            onStep={(by) => step(h.id, by)}
            onOpen={() => (inWindow ? void hub.windowShowChat(h.id) : onSelect(h.id))}
            onWindow={
              s.managed && s.ranThisRun && !inWindow
                ? () => {
                    close(h.id);
                    void hub.windowOpen('chats', [h.id]);
                  }
                : undefined
            }
            onClose={() => close(h.id)}
            onSent={() => {
              const anim = map.current.anim;
              anim.sent.set(h.id, anim.time);
              if (!map.current.reduced) anim.waves.push({ id: h.id, color: HOLO, size: 40, at: anim.time + 0.75 });
            }}
          />
        );
      })}
    </div>
  );

  if (wall) {
    return (
      <div className={`modal overview-modal overview-wall${isMac ? ' mac' : ''}`} role="main" aria-label="Overview">
        <div className="ov-wall-drag" aria-hidden="true" />
        <div className="modal-head">
          <h2>Overview</h2>
        </div>
        {body}
      </div>
    );
  }
  return (
    <Modal title="Overview" className="overview-modal" onClose={onClose ?? noSize} onEscape={onEscape}>
      {body}
    </Modal>
  );
}
