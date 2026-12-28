import {asMonitorIndex} from '../core/monitor.js';
import type {WindowMove, WindowPlacement} from '../core/workspaces.js';

export interface ShellWindow {
    change_workspace_by_index(index: number, append: boolean): void;
    get_monitor(): number;
    get_window_type(): number;
    is_on_all_workspaces(): boolean;
}

export interface ShellWorkspace {
    list_windows(): ShellWindow[];
}

export interface WorkspaceProvider {
    get_n_workspaces(): number;
    get_workspace_by_index(index: number): ShellWorkspace | null;
}

/** A workspace's windows, the most recently used first. */
export type RecentWindows = (workspace: ShellWorkspace) => readonly ShellWindow[];

/** Placements come out the most recently used first within each workspace. */
export function getWindowPlacements(
    provider: WorkspaceProvider,
    normalWindowType: number,
    recentWindows: RecentWindows
): WindowPlacement<ShellWindow>[] {
    const placements: WindowPlacement<ShellWindow>[] = [];
    const seen = new Set<ShellWindow>();

    for (let workspace = 0; workspace < provider.get_n_workspaces(); workspace += 1) {
        const shellWorkspace = provider.get_workspace_by_index(workspace);

        if (shellWorkspace === null) {
            continue;
        }

        const windows = byRecency(shellWorkspace.list_windows(), recentWindows(shellWorkspace));

        for (const window of windows) {
            if (
                seen.has(window) ||
                window.get_window_type() !== normalWindowType ||
                window.is_on_all_workspaces()
            ) {
                continue;
            }

            seen.add(window);
            placements.push({
                id: window,
                monitor: asMonitorIndex(window.get_monitor()),
                workspace,
            });
        }
    }

    return placements;
}

// Mutter puts each window it moves at the front of the destination's most-recently-used list,
// which decides what gets focus after a switch (Desktop Icons NG activates its head). Moves
// arrive the most recently used first, so the least recent goes first and the most recent
// ends up back at the front.
export function applyWindowMoves(moves: readonly WindowMove<ShellWindow>[]): void {
    for (const {id, workspace} of [...moves].reverse()) {
        id.change_workspace_by_index(workspace, false);
    }
}

// The recency list is only an order: windows it leaves out keep their place after the rest, and
// the windows it adds from other workspaces (those demanding attention) are ignored.
function byRecency(windows: ShellWindow[], recent: readonly ShellWindow[]): ShellWindow[] {
    const rank = (window: ShellWindow): number => {
        const index = recent.indexOf(window);
        return index === -1 ? recent.length : index;
    };

    return [...windows].sort((left, right) => rank(left) - rank(right));
}
