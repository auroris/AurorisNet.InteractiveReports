import "zone.js";
import { createElement, useState as useReactState } from "react";
import { createRoot } from "react-dom/client";
import { h, render } from "preact-host";
import { useState as usePreactState } from "preact-host/hooks";

// Count scheduled tasks in every zone, including the root zone used by a custom element.
const meter = document.getElementById("zone-host");
meter.tasks = 0;
const scheduleTask = Zone.prototype.scheduleTask;
Zone.prototype.scheduleTask = function (task) {
    meter.tasks++;
    return scheduleTask.call(this, task);
};

function ReactCounter() {
    const [count, setCount] = useReactState(0);
    return createElement("button", { onClick: () => setCount(count + 1) }, `React ${count}`);
}

function PreactCounter() {
    const [count, setCount] = usePreactState(0);
    return h("button", { onClick: () => setCount(count + 1) }, `Preact ${count}`);
}

createRoot(document.getElementById("react-host")).render(createElement(ReactCounter));
render(h(PreactCounter), document.getElementById("preact-host"));
