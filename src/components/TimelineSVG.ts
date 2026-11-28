import { App } from "obsidian";
import { CanonEvent, Session, PlotlineConfig } from "../models/types";

export interface TimelineData {
    events: CanonEvent[];
    sessions: Session[];
    actLabels: Map<number, string>;
    plotlines: PlotlineConfig[];
    actCount: number;
}

interface NodePosition {
    x: number;
    y: number;
    event: CanonEvent;
    plotline: PlotlineConfig;
}

const PADDING = { top: 170, right: 40, bottom: 120, left: 100 };
const ACT_LABEL_Y = 30;
const ROW_HEIGHT = 80;
const NODE_RADIUS = 12;
const SESSION_TRACK_Y_OFFSET = 40;
const SESSION_MARKER_RADIUS = 6;
const MIN_COL_WIDTH = 300;
const MIN_NODE_GAP = 40;          // min horizontal spacing between events on a row
const PENDING_SLOT_WIDTH = 140;   // target width per not-yet-played event in the "remaining" region
const PENDING_MAX_FRAC = 0.5;     // the remaining region never takes more than half the act column

// The rendered content width for a given container width: the drawing never shrinks below its
// minimum (it scrolls instead), so widths below that produce an identical layout.
export function layoutWidth(clientWidth: number, actCount: number): number {
    return Math.max(actCount * MIN_COL_WIDTH, clientWidth - PADDING.left - PADDING.right);
}

// Rebuild on container resize, coalesced to one rebuild per animation frame (responsive, no lag),
// and skipped entirely when the effective layout width hasn't changed. Returns a cleanup fn.
export function observeTimelineResize(el: HTMLElement, actCount: number, rebuild: () => void): () => void {
    let rafId = 0;
    let lastWidth = layoutWidth(el.clientWidth, actCount);
    const observer = new ResizeObserver(() => {
        if (el.clientWidth === 0) return;
        const w = layoutWidth(el.clientWidth, actCount);
        if (w === lastWidth) return;
        lastWidth = w;
        if (rafId) return;
        rafId = window.requestAnimationFrame(() => {
            rafId = 0;
            rebuild();
        });
    });
    observer.observe(el);
    return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
        observer.disconnect();
    };
}

export function buildTimelineSVG(
    container: HTMLElement,
    data: TimelineData,
    app: App
): void {
    container.empty();

    const { events, sessions, actLabels, plotlines, actCount } = data;
    const acts = Array.from({ length: actCount }, (_, i) => i + 1);
    const hasUnassigned = events.some((e) => e.plotlines.length === 0);
    const totalRows = plotlines.length + (hasUnassigned ? 1 : 0);

    // Vertical titles need headroom above the top row sized to the longest title (~7px/char).
    const longestName = events.reduce((m, e) => Math.max(m, e.name.length), 0);
    PADDING.top = Math.max(70, longestName * 7 + ACT_LABEL_Y + 20);

    const contentWidth = layoutWidth(container.clientWidth, acts.length);
    const colWidth = contentWidth / acts.length;
    const contentHeight = totalRows * ROW_HEIGHT;
    const totalWidth = PADDING.left + contentWidth + PADDING.right;
    const totalHeight = PADDING.top + contentHeight + SESSION_TRACK_Y_OFFSET + PADDING.bottom;

    const uid = `cz-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const shadowId = `node-shadow-${uid}`;

    const wrapper = container.createDiv({ cls: "campaignitz-svg-wrapper" });

    const svg = createSVGElement("svg", {
        width: String(totalWidth),
        height: String(totalHeight),
        viewBox: `0 0 ${totalWidth} ${totalHeight}`,
        class: "campaignitz-svg",
    });
    wrapper.appendChild(svg);

    const defs = createSVGElement("defs");
    const filter = createSVGElement("filter", { id: shadowId, x: "-50%", y: "-50%", width: "200%", height: "200%" });
    filter.appendChild(createSVGElement("feDropShadow", { dx: "0", dy: "1", stdDeviation: "2", "flood-opacity": "0.3" }));
    defs.appendChild(filter);
    svg.appendChild(defs);

    drawGrid(svg, acts, plotlines, actLabels, colWidth, contentWidth, contentHeight, hasUnassigned);

    const { positions: nodePositions, sessionX } = computeLayout(events, sessions, plotlines, acts, colWidth, hasUnassigned);
    drawPlotlineConnections(svg, nodePositions, plotlines);
    drawNodes(svg, nodePositions, defs, app, shadowId);
    drawSessionTrack(svg, sessions, contentHeight, contentWidth, app, sessionX);

    setupPanZoom(wrapper, svg);
}

function drawGrid(
    svg: SVGElement,
    acts: number[],
    plotlines: PlotlineConfig[],
    actLabels: Map<number, string>,
    colWidth: number,
    contentWidth: number,
    contentHeight: number,
    hasUnassigned: boolean
): void {
    const gridGroup = createSVGElement("g", { class: "campaignitz-grid" });

    for (let i = 0; i < acts.length; i++) {
        const x = PADDING.left + i * colWidth;
        const label = actLabels.get(acts[i]) || `Act ${acts[i]}`;

        const text = createSVGElement("text", {
            x: String(x + colWidth / 2),
            y: String(ACT_LABEL_Y),
            "text-anchor": "middle",
            class: "campaignitz-act-label",
        });
        text.textContent = label;
        gridGroup.appendChild(text);

        if (i > 0) {
            gridGroup.appendChild(
                createSVGElement("line", {
                    x1: String(x),
                    y1: String(ACT_LABEL_Y + 10),
                    x2: String(x),
                    y2: String(PADDING.top + contentHeight + SESSION_TRACK_Y_OFFSET + 20),
                    class: "campaignitz-grid-line",
                })
            );
        }
    }

    for (let i = 0; i < plotlines.length; i++) {
        const y = PADDING.top + i * ROW_HEIGHT + ROW_HEIGHT / 2;

        const text = createSVGElement("text", {
            x: String(PADDING.left - 15),
            y: String(y + 5),
            "text-anchor": "end",
            class: "campaignitz-plotline-label",
            fill: plotlines[i].color,
        });
        text.textContent = plotlines[i].name;
        gridGroup.appendChild(text);

        gridGroup.appendChild(
            createSVGElement("line", {
                x1: String(PADDING.left),
                y1: String(y),
                x2: String(PADDING.left + contentWidth),
                y2: String(y),
                class: "campaignitz-plotline-track",
                stroke: plotlines[i].color,
            })
        );
    }

    if (hasUnassigned) {
        const y = PADDING.top + plotlines.length * ROW_HEIGHT + ROW_HEIGHT / 2;
        const label = createSVGElement("text", {
            x: String(PADDING.left - 15),
            y: String(y + 5),
            "text-anchor": "end",
            class: "campaignitz-plotline-label",
            fill: "var(--text-faint)",
        });
        label.textContent = "Other";
        gridGroup.appendChild(label);

        gridGroup.appendChild(
            createSVGElement("line", {
                x1: String(PADDING.left),
                y1: String(y),
                x2: String(PADDING.left + contentWidth),
                y2: String(y),
                class: "campaignitz-plotline-track",
                stroke: "var(--text-faint)",
            })
        );
    }

    svg.appendChild(gridGroup);
}

const UNASSIGNED_PLOTLINE: PlotlineConfig = { id: "__unassigned__", name: "Other", color: "var(--text-faint)" };

// Each act splits into a played (left) and a remaining (right) region. Completed beats sit above
// the earliest session that introduced them; not-yet-played beats spread evenly across the right
// region so they stay readable even when the act has many tightly packed sessions.
function computeLayout(
    events: CanonEvent[],
    sessions: Session[],
    plotlines: PlotlineConfig[],
    acts: number[],
    colWidth: number,
    hasUnassigned: boolean
): { positions: NodePosition[]; sessionX: Map<string, number> } {
    const plotlineMap = new Map(plotlines.map((p) => [p.id, p]));
    const datedSessions = sessions.filter((s) => s.playedOn);

    // Session slot index within its act (sessions arrive pre-sorted by date).
    const sessionSlot = new Map<string, number>();
    const sessionCountPerAct = new Map<number, number>();
    for (const act of acts) {
        const actSessions = datedSessions.filter((s) => s.act === act);
        actSessions.forEach((s, i) => sessionSlot.set(s.filePath, i));
        sessionCountPerAct.set(act, actSessions.length);
    }

    // Event name → sessions referencing it (as canon event or sidequest).
    const refsByName = new Map<string, Session[]>();
    for (const s of datedSessions) {
        for (const name of [...s.canonEvents, ...s.sidequests]) {
            const arr = refsByName.get(name) || [];
            arr.push(s);
            refsByName.set(name, arr);
        }
    }
    const anchorSlot = (event: CanonEvent): number | null => {
        const refs = (refsByName.get(event.name) || []).filter((s) => s.act === event.act);
        if (!refs.length) return null;
        // Anchor to the earliest referencing session (where the beat is introduced) so events
        // stay in chronological / Canon Events order even when one spans several sessions.
        const earliest = refs.reduce((a, b) => (a.playedOn!.getTime() <= b.playedOn!.getTime() ? a : b));
        return sessionSlot.get(earliest.filePath) ?? null;
    };

    // Split each act: played sessions + completed beats fill the LEFT region; not-yet-played
    // beats spread evenly across a dedicated region on the RIGHT (the "remaining time" in the act).
    const pendingByAct = new Map<number, CanonEvent[]>();
    for (const event of events) {
        if (acts.indexOf(event.act) === -1 || event.completed) continue;
        const arr = pendingByAct.get(event.act) || [];
        arr.push(event); // events keep Canon Events order
        pendingByAct.set(event.act, arr);
    }

    const actGeom = (act: number) => {
        const colStart = PADDING.left + acts.indexOf(act) * colWidth;
        const nS = sessionCountPerAct.get(act) || 0;
        const nP = (pendingByAct.get(act) || []).length;
        let leftWidth: number;
        if (nS === 0) leftWidth = 0;                 // future act — the whole column is "remaining"
        else if (nP === 0) leftWidth = colWidth;     // act fully played
        else leftWidth = colWidth - Math.min(nP * PENDING_SLOT_WIDTH, colWidth * PENDING_MAX_FRAC);
        return { colStart, nS, nP, leftWidth };
    };
    const sessionXInAct = (act: number, slot: number): number => {
        const { colStart, nS, leftWidth } = actGeom(act);
        return colStart + (leftWidth / (nS + 1)) * (slot + 1);
    };

    // x per event: completed beats sit above their earliest session (left region); pending
    // beats are spread across the act's right region in Canon Events order.
    const eventX = new Map<CanonEvent, number>();
    for (const event of events) {
        if (acts.indexOf(event.act) === -1 || !event.completed) continue;
        const aSlot = anchorSlot(event);
        const { colStart, leftWidth } = actGeom(event.act);
        eventX.set(event, aSlot !== null ? sessionXInAct(event.act, aSlot) : colStart + leftWidth / 2);
    }
    for (const [act, list] of pendingByAct) {
        const { colStart, leftWidth, nP } = actGeom(act);
        const rightWidth = colWidth - leftWidth;
        list.forEach((event, j) => {
            eventX.set(event, colStart + leftWidth + (rightWidth / (nP + 1)) * (j + 1));
        });
    }

    // Enforce a min gap between events per row, but keep ONE shared x per event so a
    // multi-plotline event renders as a single vertical pill (not slanted). Events are
    // resolved left→right; each is pushed right of the last on any row it occupies.
    const finalX = new Map<CanonEvent, number>();
    const lastXByRow = new Map<string, number>();
    const ordered = events
        .filter((e) => acts.indexOf(e.act) !== -1)
        .sort((a, b) => (eventX.get(a) ?? 0) - (eventX.get(b) ?? 0));
    for (const event of ordered) {
        const rows = event.plotlines.length ? event.plotlines : (hasUnassigned ? ["__unassigned__"] : []);
        let x = eventX.get(event) ?? 0;
        for (const plId of rows) {
            const last = lastXByRow.get(`${event.act}-${plId}`);
            if (last !== undefined) x = Math.max(x, last + MIN_NODE_GAP);
        }
        // Keep the node inside its own act column even if the gap nudge would push it over.
        const colEnd = PADDING.left + (acts.indexOf(event.act) + 1) * colWidth;
        x = Math.min(x, colEnd - NODE_RADIUS);
        for (const plId of rows) lastXByRow.set(`${event.act}-${plId}`, x);
        finalX.set(event, x);
    }

    const positions: NodePosition[] = [];
    for (const event of events) {
        const x = finalX.get(event);
        if (x === undefined) continue;

        if (event.plotlines.length === 0 && hasUnassigned) {
            const y = PADDING.top + plotlines.length * ROW_HEIGHT + ROW_HEIGHT / 2;
            positions.push({ x, y, event, plotline: UNASSIGNED_PLOTLINE });
            continue;
        }

        for (const plId of event.plotlines) {
            const pl = plotlineMap.get(plId);
            if (!pl) continue;
            const plIndex = plotlines.findIndex((p) => p.id === plId);
            if (plIndex === -1) continue;
            const y = PADDING.top + plIndex * ROW_HEIGHT + ROW_HEIGHT / 2;
            positions.push({ x, y, event, plotline: pl });
        }
    }

    const sessionX = new Map<string, number>();
    for (const s of datedSessions) {
        sessionX.set(s.filePath, sessionXInAct(s.act, sessionSlot.get(s.filePath) ?? 0));
    }

    return { positions, sessionX };
}

function drawPlotlineConnections(
    svg: SVGElement,
    positions: NodePosition[],
    plotlines: PlotlineConfig[]
): void {
    const group = createSVGElement("g", { class: "campaignitz-connections" });

    for (const pl of plotlines) {
        const plNodes = positions
            .filter((p) => p.plotline.id === pl.id)
            .sort((a, b) => a.x - b.x);

        for (let i = 1; i < plNodes.length; i++) {
            group.appendChild(
                createSVGElement("line", {
                    x1: String(plNodes[i - 1].x),
                    y1: String(plNodes[i - 1].y),
                    x2: String(plNodes[i].x),
                    y2: String(plNodes[i].y),
                    stroke: pl.color,
                    "stroke-width": "2",
                    "stroke-opacity": "0.4",
                })
            );
        }
    }

    svg.appendChild(group);
}

function checkPath(x: number, y: number): SVGElement {
    return createSVGElement("path", {
        d: `M${x - 4},${y} L${x - 1},${y + 3} L${x + 5},${y - 4}`,
        stroke: "white",
        "stroke-width": "2",
        fill: "none",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        class: "campaignitz-check",
    });
}

interface Box { x0: number; y0: number; x1: number; y1: number; }

function overlaps(a: Box, b: Box): boolean {
    return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

// Candidate label spots for a node. Titles are vertical (rotated -90°, reading bottom-to-top),
// placed above the node by default and below only if that spot is taken. Vertical text is ~1 line
// thick, so neighbouring titles rarely collide horizontally. `len` is the measured text length.
function labelCandidates(x: number, topY: number, bottomY: number, len: number): Array<{ ax: number; ay: number; box: Box }> {
    const gap = 8, band = 14, pad = 2;
    // Anchor (start) sits at the bottom of the text; rotate(-90) makes it read upward from there.
    const make = (ay: number) => ({ ax: x, ay, box: { x0: x - band / 2 - pad, y0: ay - len - pad, x1: x + band / 2 + pad, y1: ay + pad } });
    return [
        make(topY - NODE_RADIUS - gap),                    // above the node, reading up
        make(bottomY + NODE_RADIUS + gap + len),           // below the node, reading up
    ];
}

function drawNodes(
    svg: SVGElement,
    positions: NodePosition[],
    defs: SVGElement,
    app: App,
    shadowId: string
): void {
    const group = createSVGElement("g", { class: "campaignitz-nodes" });

    // One shape per event: a circle for a single plotline, a vertical pill spanning rows
    // (with a gradient across the plotline colors) when the event belongs to several.
    const byEvent = new Map<CanonEvent, NodePosition[]>();
    for (const pos of positions) {
        const arr = byEvent.get(pos.event) || [];
        arr.push(pos);
        byEvent.set(pos.event, arr);
    }

    const entries = [...byEvent.entries()].map(([event, nodes]) => {
        nodes.sort((a, b) => a.y - b.y);
        return { event, nodes, x: nodes[0].x, topY: nodes[0].y, bottomY: nodes[nodes.length - 1].y };
    });

    const occupied: Box[] = [];
    const labels: Array<{ event: CanonEvent; el: SVGTextElement; x: number; topY: number; bottomY: number }> = [];

    let gradSeq = 0;
    for (const { event, nodes, x, topY, bottomY } of entries) {
        const multi = nodes.length > 1;

        const nodeGroup = createSVGElement("g", {
            class: event.filePath ? "campaignitz-node campaignitz-clickable" : "campaignitz-node",
            "data-filepath": event.filePath || "",
        });

        let paint = nodes[0].plotline.color;
        if (multi) {
            const gradId = `${shadowId}-grad-${gradSeq++}`;
            const grad = createSVGElement("linearGradient", {
                id: gradId,
                gradientUnits: "userSpaceOnUse",
                x1: String(x), y1: String(topY), x2: String(x), y2: String(bottomY),
            });
            // Solid colour band per plotline with a short crisp transition at each boundary,
            // rather than one long blend that muddies into a single colour in the middle.
            const span = bottomY - topY || 1;
            const blend = Math.min(0.1, 5 / span);
            const addStop = (o: number, color: string) =>
                grad.appendChild(createSVGElement("stop", {
                    offset: `${Math.max(0, Math.min(1, o)) * 100}%`,
                    "stop-color": color,
                }));
            addStop(0, nodes[0].plotline.color);
            for (let i = 1; i < nodes.length; i++) {
                const mid = ((nodes[i - 1].y + nodes[i].y) / 2 - topY) / span;
                addStop(mid - blend, nodes[i - 1].plotline.color);
                addStop(mid + blend, nodes[i].plotline.color);
            }
            addStop(1, nodes[nodes.length - 1].plotline.color);
            defs.appendChild(grad);
            paint = `url(#${gradId})`;
        }

        if (multi) {
            nodeGroup.appendChild(createSVGElement("rect", {
                x: String(x - NODE_RADIUS),
                y: String(topY - NODE_RADIUS),
                width: String(NODE_RADIUS * 2),
                height: String(bottomY - topY + NODE_RADIUS * 2),
                rx: String(NODE_RADIUS),
                ry: String(NODE_RADIUS),
                fill: event.completed ? paint : "var(--background-primary)",
                stroke: paint,
                "stroke-width": "2.5",
                filter: `url(#${shadowId})`,
            }));
        } else {
            nodeGroup.appendChild(createSVGElement("circle", {
                cx: String(x),
                cy: String(topY),
                r: String(NODE_RADIUS),
                fill: event.completed ? paint : "var(--background-primary)",
                stroke: paint,
                "stroke-width": "2.5",
                filter: `url(#${shadowId})`,
            }));
        }

        if (event.completed) {
            for (const n of nodes) nodeGroup.appendChild(checkPath(x, n.y));
        }

        // Node shapes are obstacles for every label.
        occupied.push({ x0: x - NODE_RADIUS, y0: topY - NODE_RADIUS, x1: x + NODE_RADIUS, y1: bottomY + NODE_RADIUS });

        const label = createSVGElement("text", {
            "text-anchor": "start",
            class: "campaignitz-node-label",
        });
        label.textContent = event.name;
        nodeGroup.appendChild(label);
        labels.push({ event, el: label, x, topY, bottomY });

        if (event.filePath) {
            nodeGroup.addEventListener("click", () => {
                void app.workspace.openLinkText(event.filePath!, "", false);
            });
        }

        group.appendChild(nodeGroup);
    }

    // Group must be in the DOM before text can be measured.
    svg.appendChild(group);

    // Place each label vertically in the first free candidate spot near its node (left→right).
    labels.sort((a, b) => a.x - b.x);
    for (const { el, x, topY, bottomY } of labels) {
        const len = el.getComputedTextLength() || (el.textContent?.length ?? 0) * 6;
        const cands = labelCandidates(x, topY, bottomY, len);
        const chosen = cands.find((c) => !occupied.some((o) => overlaps(c.box, o))) ?? cands[0];
        el.setAttribute("x", String(chosen.ax));
        el.setAttribute("y", String(chosen.ay));
        el.setAttribute("transform", `rotate(-90, ${chosen.ax}, ${chosen.ay})`);
        occupied.push(chosen.box);
    }
}

function drawSessionTrack(
    svg: SVGElement,
    sessions: Session[],
    contentHeight: number,
    contentWidth: number,
    app: App,
    sessionX: Map<string, number>
): void {
    const group = createSVGElement("g", { class: "campaignitz-session-track" });
    const trackY = PADDING.top + contentHeight + SESSION_TRACK_Y_OFFSET;

    group.appendChild(
        createSVGElement("line", {
            x1: String(PADDING.left),
            y1: String(trackY),
            x2: String(PADDING.left + contentWidth),
            y2: String(trackY),
            class: "campaignitz-session-line",
        })
    );

    const trackLabel = createSVGElement("text", {
        x: String(PADDING.left - 15),
        y: String(trackY + 5),
        "text-anchor": "end",
        class: "campaignitz-plotline-label campaignitz-session-track-label",
    });
    trackLabel.textContent = "Sessions";
    group.appendChild(trackLabel);

    const datedSessions = sessions.filter((s) => s.playedOn);
    if (datedSessions.length === 0) {
        svg.appendChild(group);
        return;
    }

    const now = new Date();
    let youAreHereIndex = -1;

    for (let i = 0; i < datedSessions.length; i++) {
        const session = datedSessions[i];
        const x = sessionX.get(session.filePath) ?? 0;

        if (session.playedOn! <= now) {
            youAreHereIndex = i;
        }

        const marker = createSVGElement("circle", {
            cx: String(x),
            cy: String(trackY),
            r: String(SESSION_MARKER_RADIUS),
            class: "campaignitz-session-marker",
        });

        const tooltipGroup = createSVGElement("g", {
            class: "campaignitz-session-tooltip-trigger campaignitz-clickable",
            "data-filepath": session.filePath,
        });
        tooltipGroup.appendChild(marker);

        const labelInterval = datedSessions.length <= 10 ? 1 : datedSessions.length <= 20 ? 5 : 10;
        const showLabel = session.number >= 0 &&
            (session.number % labelInterval === 0 || i === datedSessions.length - 1);

        if (showLabel) {
            const sessionLabel = createSVGElement("text", {
                x: String(x),
                y: String(trackY + 20),
                "text-anchor": "middle",
                class: "campaignitz-session-number",
            });
            sessionLabel.textContent = `#${session.number}`;
            tooltipGroup.appendChild(sessionLabel);
        }

        tooltipGroup.addEventListener("click", () => {
            void app.workspace.openLinkText(session.filePath, "", false);
        });

        const tooltipData = buildTooltipText(session);
        tooltipGroup.addEventListener("mouseenter", (e: Event) => {
            const parent = svg.parentElement;
            if (parent) showTooltip(parent, e as MouseEvent, tooltipData);
        });
        tooltipGroup.addEventListener("mouseleave", () => {
            const parent = svg.parentElement;
            if (parent) hideTooltip(parent);
        });

        group.appendChild(tooltipGroup);
    }

    if (youAreHereIndex >= 0) {
        const session = datedSessions[youAreHereIndex];
        const x = sessionX.get(session.filePath) ?? 0;

        const arrowY = trackY - 25;
        const arrow = createSVGElement("g", { class: "campaignitz-you-are-here" });

        arrow.appendChild(
            createSVGElement("polygon", {
                points: `${x - 8},${arrowY - 16} ${x + 8},${arrowY - 16} ${x},${arrowY}`,
                class: "campaignitz-here-arrow",
            })
        );

        const hereLabel = createSVGElement("text", {
            x: String(x),
            y: String(arrowY - 22),
            "text-anchor": "middle",
            class: "campaignitz-here-label",
        });
        hereLabel.textContent = "YOU ARE HERE";
        arrow.appendChild(hereLabel);

        group.appendChild(arrow);
    }

    svg.appendChild(group);
}

function buildTooltipText(session: Session): string {
    const lines: string[] = [];
    if (session.number >= 0) lines.push(`Session ${session.number}`);
    if (session.playedOn) lines.push(`Played: ${session.playedOn.toLocaleDateString()}`);
    if (session.gameDate) lines.push(`In-game: ${session.gameDate}`);
    if (session.level != null) lines.push(`Level: ${session.level}`);
    if (session.characters.length) lines.push(`Party: ${session.characters.join(", ")}`);
    return lines.join("\n");
}

function showTooltip(container: HTMLElement, e: MouseEvent, text: string): void {
    hideTooltip(container);
    const tip = container.createDiv({ cls: "campaignitz-tooltip" });
    tip.textContent = text;
    const rect = container.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;
    tip.setCssStyles({ left: `${offsetX + 12}px`, top: `${offsetY - 10}px` });
}

function hideTooltip(container: HTMLElement): void {
    const existing = container.querySelector(".campaignitz-tooltip");
    if (existing) existing.remove();
}

function setupPanZoom(wrapper: HTMLElement, svg: SVGElement): void {
    let isPanning = false;
    let startX = 0;
    let startY = 0;
    let scrollLeft = 0;
    let scrollTop = 0;

    wrapper.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        const target = e.target as Element;
        if (target.closest(".campaignitz-node") || target.closest(".campaignitz-session-tooltip-trigger")) return;
        isPanning = true;
        startX = e.clientX;
        startY = e.clientY;
        scrollLeft = wrapper.scrollLeft;
        scrollTop = wrapper.scrollTop;
        wrapper.addClass("campaignitz-panning");
        e.preventDefault();
    });

    const onMouseMove = (e: MouseEvent): void => {
        if (!isPanning) return;
        wrapper.scrollLeft = scrollLeft - (e.clientX - startX);
        wrapper.scrollTop = scrollTop - (e.clientY - startY);
    };

    const onMouseUp = (): void => {
        isPanning = false;
        wrapper.removeClass("campaignitz-panning");
    };

    wrapper.ownerDocument.addEventListener("mousemove", onMouseMove);
    wrapper.ownerDocument.addEventListener("mouseup", onMouseUp);

    const cleanup = (): void => {
        wrapper.ownerDocument.removeEventListener("mousemove", onMouseMove);
        wrapper.ownerDocument.removeEventListener("mouseup", onMouseUp);
    };

    const observer = new MutationObserver(() => {
        if (!wrapper.isConnected) {
            cleanup();
            observer.disconnect();
        }
    });
    observer.observe(wrapper.parentElement || wrapper.ownerDocument.body, { childList: true, subtree: true });

    let scale = 1;
    wrapper.addEventListener("wheel", (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const delta = e.deltaY > 0 ? 0.9 : 1.1;
        scale = Math.min(3, Math.max(0.3, scale * delta));
        svg.setCssStyles({ transform: `scale(${scale})`, transformOrigin: "0 0" });
    }, { passive: false });
}

function createSVGElement<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: Record<string, string>): SVGElementTagNameMap[K] {
    const el = createSvg(tag, attrs ? { attr: attrs } : undefined);
    return el;
}
