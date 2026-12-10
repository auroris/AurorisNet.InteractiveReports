// Chart.js assembly boundary. This is the only module that knows Chart.js, which is tree-shaken down
// to the chart forms the state document allows.

import {
    ArcElement,
    BarController,
    BarElement,
    BubbleController,
    CategoryScale,
    Chart,
    Filler,
    Legend,
    LineController,
    LineElement,
    LinearScale,
    PieController,
    PointElement,
    ScatterController,
    Tooltip,
} from "chart.js";
import { readTheme, withAlpha, sliceColors } from "./theme.js";

Chart.register(
    ArcElement,
    BarController,
    BarElement,
    BubbleController,
    CategoryScale,
    Filler,
    Legend,
    LineController,
    LineElement,
    LinearScale,
    PieController,
    PointElement,
    ScatterController,
    Tooltip);

/**
 * Formats a numeric value with locale-aware separators and requested precision.
 *
 * @param {unknown} value - A chart value; numeric values receive localized separators.
 * @param {string} locale - The BCP 47 locale used for numeric formatting.
 * @returns {string} A number with at most two fractional digits, or the value coerced to text.
 */
const formatNumber = (value, locale) =>
    typeof value === "number" ? value.toLocaleString(locale, { maximumFractionDigits: 2 }) : String(value);

/**
 * Creates a responsive Chart.js instance for the supplied report chart specification.
 *
 * @param {HTMLCanvasElement} canvas - The themed canvas on which Chart.js will render.
 * @param {object} spec - The validated type, orientation, labels, numeric values, display values, metric label, locale, and optional axis titles.
 * @returns {Chart} The live Chart.js instance; callers are responsible for destroying it.
 *
 * Side effects: initializes Chart.js against the canvas and installs its responsive and interaction handlers.
 */
export function renderChart(canvas, spec) {
    const theme = readTheme(canvas);
    const font = theme.font;
    const pie = spec.type === "pie";
    const point = spec.type === "scatter" || spec.type === "bubble";
    const horizontal = !pie && spec.horizontal;
    const colors = sliceColors(1 + Math.max(...spec.datasets.map(dataset => dataset.slot)), theme.palette);
    const datasets = spec.datasets.map(({ label, values, slot }) => {
        const color = colors[slot];
        const dataset = { label, data: values };
        if (pie) {
            // Invariant: 2px surface ring between slices so adjacent fills never touch.
            dataset.backgroundColor = sliceColors(values.length, theme.palette);
            dataset.borderColor = theme.surface;
            dataset.borderWidth = 2;
        } else if (point) {
            dataset.backgroundColor = color;
        } else if (spec.type === "bar") {
            dataset.backgroundColor = color;
            dataset.borderRadius = 4;
            dataset.maxBarThickness = 40;
        } else {
            dataset.borderColor = color;
            dataset.borderWidth = 2;
            dataset.pointRadius = 2;
            dataset.pointHoverRadius = 4;
            dataset.pointHitRadius = 8;
            dataset.pointBackgroundColor = color;
            if (spec.type === "line" && slot) dataset.borderDash = [3 + 2 * (slot % 5), 2 + Math.floor(slot / 5)];
            if (spec.type === "area") {
                dataset.fill = spec.stacked ? "stack" : "origin";
                dataset.backgroundColor = withAlpha(color, 0.18);
            }
        }
        return dataset;
    });

    const axisTitle = text => ({ display: !!text, text: text ?? "", color: theme.text, font });
    const categoryAxis = {
        stacked: spec.stacked,
        grid: { display: false },
        border: { color: theme.grid },
        ticks: { color: theme.text, font, autoSkip: true, maxRotation: 50 },
        title: axisTitle(spec.labelAxisTitle),
    };
    const valueAxis = {
        stacked: spec.stacked,
        // Bars and filled areas encode magnitude from zero; a cut axis would lie.
        beginAtZero: spec.type === "bar" || spec.type === "area",
        grid: { color: theme.grid, drawTicks: false },
        border: { display: false },
        ticks: { color: theme.text, font, callback: value => formatNumber(value, spec.locale), padding: 6 },
        title: axisTitle(spec.valueAxisTitle),
    };

    const tooltipValue = ctx => pie
        ? ctx.parsed
        : horizontal ? ctx.parsed.x : ctx.parsed.y;

    return new Chart(canvas, {
        type: spec.type === "area" ? "line" : spec.type,
        data: { labels: spec.labels, datasets },
        options: {
            ...(pie && spec.hole ? { cutout: "50%" } : {}),
            ...(spec.preview ? { events: [] } : {}),
            responsive: !spec.preview,
            maintainAspectRatio: false,
            animation: spec.preview || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
                ? false
                : { duration: 300 },
            indexAxis: horizontal ? "y" : "x",
            interaction: point || pie || spec.type === "bar"
                ? { mode: "nearest", intersect: true }
                : { mode: "index", intersect: false },
            scales: pie ? {} : point ? { x: { ...valueAxis, type: "linear", title: axisTitle(spec.labelAxisTitle) }, y: valueAxis } : horizontal
                ? { x: valueAxis, y: categoryAxis }
                : { x: categoryAxis, y: valueAxis },
            plugins: {
                legend: { display: pie || datasets.length > 1, position: pie ? "right" : "top", ...(pie ? {} : { onClick: null }),
                    labels: { color: theme.text, font, boxWidth: 10, boxHeight: 10 } },
                tooltip: {
                    enabled: !spec.preview,
                    callbacks: {
                        label: ctx => {
                            const metric = spec.datasets[ctx.datasetIndex];
                            if (point) return metric.displayValues[ctx.dataIndex];
                            const value = tooltipValue(ctx);
                            const display = metric.displayValues[ctx.dataIndex] ?? formatNumber(value, spec.locale);
                            if (!pie) return `${metric.label}: ${display}`;
                            const total = metric.values.reduce((sum, v) => sum + (v ?? 0), 0);
                            const pct = total ? ` (${(value / total * 100).toLocaleString(spec.locale, { maximumFractionDigits: 1 })}%)` : "";
                            return `${metric.label}: ${display}${pct}`;
                        },
                    },
                },
            },
        },
    });
}
