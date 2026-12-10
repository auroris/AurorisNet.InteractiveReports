// Saved-report authoring dialog: handles Save, Save As, collision replacement, and global publication.

import { createRef, h } from "preact";
import { confirmDialog, openDialog } from "../../core/dialog.js";
import { mount } from "../../core/preact-mount.js";
import { Field } from "../components/fields.js";
import {
    canManageCurrentSaved,
    canManageSaved,
    canRequestAdministration,
    sameTitle,
    saveReport,
} from "../saved.js";

/**
 * Opens Save or Save As and routes create, update, and title-collision replacement through the saved-report controller.
 *
 * @param {object} w - The report controller containing current saved metadata, cached summaries, identity hints, and state.
 * @param {{asNew: boolean}} options - Whether the dialog must create a new report instead of updating a manageable current report.
 * @returns {void} No value.
 *
 * Side effects: opens modeless and modal dialogs and may perform saved-report network writes, update caches, and show errors.
 */
export function saveDialog(w, { asNew }) {
    const updating = !asNew && canManageCurrentSaved(w);
    const initialGlobal = updating && !!w.currentSaved.isGlobal;
    const titleInput = createRef();
    const globalCheckbox = createRef();

    openDialog({
        owner: w,
        title: w.t(updating ? "saved.saveTitle" : "saved.saveAsTitle"),
        width: "26rem",
        applyLabel: w.t("menu.save"),
        build: body => mount(w, body, [
            h(Field, { label: w.t("common.name") }, h("input", {
                ref: titleInput, class: "ir-input", type: "text", maxLength: 200, required: true,
                defaultValue: updating ? w.currentSaved.title : "", placeholder: w.t("saved.namePlaceholder"),
            })),
            canRequestAdministration(w) && h("label", { class: "ir-checkline" }, h("input", {
                ref: globalCheckbox, type: "checkbox", defaultChecked: initialGlobal,
                disabled: updating && !!w.currentSaved.isDefault,
            }), w.t("saved.globalHelp")),
        ]),
        onApply: async () => {
            const title = titleInput.current.value.trim();
            if (!title) throw new Error(w.t("saved.enterName"));
            const requestedPublic = canRequestAdministration(w) && (globalCheckbox.current?.checked ?? initialGlobal);
            if (!updating) {
                const isPublic = saved => saved.isDefault || saved.isGlobal;
                const matches = (w.savedList ?? [])
                    .filter(saved => sameTitle(saved.title, title))
                    .filter(saved => requestedPublic ? isPublic(saved) : isPublic(saved) || saved.mine);
                if (matches.length > 1)
                    throw new Error(w.t("saved.duplicateNames", { title }));
                if (matches.length === 1) {
                    const target = matches[0];
                    if (isPublic(target) !== requestedPublic || !canManageSaved(w, target))
                        throw new Error(w.t("saved.cannotReplace", { title }));
                    const replace = await confirmDialog(
                        w,
                        w.t("saved.replaceTitle"),
                        w.t("saved.replaceConfirm", { title: target.title }),
                        w.t("saved.replace"));
                    if (!replace) return false;
                    await saveReport(w, {
                        title: target.title,
                        isGlobal: target.isGlobal,
                        asNew: false,
                        target,
                    });
                    return;
                }
            }
            return saveReport(w, {
                title,
                isGlobal: requestedPublic,
                asNew: !updating,
            });
        },
    });
}
