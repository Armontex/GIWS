import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import type Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

export const METRICS = {};
const shellGlobal = global as unknown as Shell.Global;

interface WorkspaceAnimationMonitor {
    readonly _container: {x: number; y: number};
    connect(signal: 'notify::progress', callback: () => void): number;
    readonly index: number;
    readonly opacity: number;
    readonly visible: boolean;
}

interface WorkspaceAnimationController {
    _switchData: {
        baseMonitorGroup?: {readonly progress: number};
        monitors: WorkspaceAnimationMonitor[];
    } | null;
    readonly _swipeTracker: SwipeTracker;
    animateSwitch: (
        this: WorkspaceAnimationController,
        from: number,
        to: number,
        direction: Meta.MotionDirection,
        onComplete: () => void
    ) => void;
}

interface SwipeTracker {
    emit(signal: string, ...args: number[]): void;
}

interface AnimationSnapshot {
    index: number;
    moved: boolean;
    visible: boolean;
}

interface AnimationObservation {
    monitors: AnimationSnapshot[] | null;
}

interface OverviewFacade {
    hide: () => void;
    show: () => void;
    readonly _overview: {
        readonly controls: {
            readonly _workspacesDisplay: OverviewWorkspacesDisplay;
            prepareToEnterOverview(): void;
        };
    };
    readonly visible: boolean;
}

interface OverviewAdjustment {
    readonly value: number;
}

interface OverviewWorkspaceActor {
    readonly metaWorkspace: Meta.Workspace;
}

interface OverviewWorkspaceView {
    readonly _monitorIndex: number;
    readonly _scrollAdjustment: OverviewAdjustment;
    readonly _workspaces: OverviewWorkspaceActor[];
}

interface SecondaryOverviewWorkspaceView {
    readonly _monitorIndex: number;
    readonly _workspacesView: OverviewWorkspaceView;
}

interface OverviewWorkspacesDisplay {
    readonly _scrollAdjustment: OverviewAdjustment;
    readonly _swipeTracker: SwipeTracker;
    readonly _workspacesViews: (OverviewWorkspaceView | SecondaryOverviewWorkspaceView)[];
}

interface WorkspaceWindowManager {
    _shouldAnimate: () => boolean;
    _workspaceAnimation: WorkspaceAnimationController;
    _workspaceSwitcherPopup: {
        readonly _activeWorkspaceIndex: number;
        get_constraints(): {index?: number}[];
    } | null;
}

interface ShellMainFacade {
    readonly overview: OverviewFacade;
    readonly wm: WorkspaceWindowManager;
}

function assert(condition: unknown, message: string): asserts condition {
    if (!condition) {
        throw new Error(message);
    }
}

function normalWindows(): Meta.Window[] {
    return shellGlobal
        .get_window_actors()
        .map(actor => actor.meta_window)
        .filter(
            (window): window is Meta.Window =>
                window !== null && window.get_window_type() === Meta.WindowType.NORMAL
        );
}

async function createWindow(): Promise<Meta.Window> {
    const before = new Set(normalWindows());

    await Scripting.createTestWindow({width: 320, height: 240});
    await Scripting.waitTestWindows();
    await Scripting.waitLeisure();

    const created = normalWindows().find(window => !before.has(window));
    assert(created !== undefined, 'test window was not created');
    return created;
}

function workspaceOf(window: Meta.Window): number {
    return window.get_workspace().index();
}

async function waitUntil(predicate: () => boolean, message: string): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (predicate()) {
            return;
        }
        await Scripting.sleep(50);
    }

    throw new Error(message);
}

function sendWorkspaceShortcut(device: Clutter.VirtualInputDevice, key: number): void {
    const time = Clutter.get_current_event_time() * 1000;

    device.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
    device.notify_keyval(time, Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
    device.notify_keyval(time, key, Clutter.KeyState.PRESSED);
    device.notify_keyval(time, key, Clutter.KeyState.RELEASED);
    device.notify_keyval(time, Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
    device.notify_keyval(time, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
}

function popupMonitor(windowManager: WorkspaceWindowManager): number | null {
    const constraint = windowManager._workspaceSwitcherPopup
        ?.get_constraints()
        .find(candidate => typeof candidate.index === 'number');
    return constraint?.index ?? null;
}

function hasAnimation(
    monitors: readonly AnimationSnapshot[] | null,
    index: number,
    moved: boolean,
    visible: boolean
): boolean {
    return (
        monitors?.some(
            monitor =>
                monitor.index === index && monitor.moved === moved && monitor.visible === visible
        ) ?? false
    );
}

function observeAnimations(controller: WorkspaceAnimationController): AnimationSnapshot[] | null {
    return (
        controller._switchData?.monitors.map(monitor => {
            const initialX = monitor._container.x;
            const initialY = monitor._container.y;
            const snapshot = {
                index: monitor.index,
                moved: false,
                visible: monitor.visible && monitor.opacity > 0,
            };
            monitor.connect('notify::progress', () => {
                snapshot.moved ||=
                    monitor._container.x !== initialX || monitor._container.y !== initialY;
            });
            return snapshot;
        }) ?? null
    );
}

function observedAnimations(observation: AnimationObservation): AnimationSnapshot[] | null {
    return observation.monitors;
}

function overviewWorkspaceView(
    display: OverviewWorkspacesDisplay,
    monitor: number
): OverviewWorkspaceView {
    const candidate = display._workspacesViews.find(view => view._monitorIndex === monitor);
    assert(candidate !== undefined, `overview view for monitor ${String(monitor)} is unavailable`);
    return '_workspacesView' in candidate ? candidate._workspacesView : candidate;
}

export async function run(): Promise<void> {
    await Scripting.sleep(1000);
    assert(shellGlobal.display.get_n_monitors() === 2, 'expected two monitors');
    assert(shellGlobal.workspace_manager.get_n_workspaces() === 4, 'expected four workspaces');

    const primaryCurrent = await createWindow();
    primaryCurrent.move_to_monitor(0);
    const primaryNext = await createWindow();
    primaryNext.move_to_monitor(0);
    primaryNext.change_workspace_by_index(1, false);
    const secondaryCurrent = await createWindow();
    secondaryCurrent.move_to_monitor(1);
    const secondaryNext = await createWindow();
    secondaryNext.move_to_monitor(1);
    secondaryNext.change_workspace_by_index(1, false);

    await waitUntil(
        () =>
            primaryCurrent.get_monitor() === 0 &&
            primaryNext.get_monitor() === 0 &&
            workspaceOf(primaryNext) === 1 &&
            secondaryCurrent.get_monitor() === 1 &&
            secondaryNext.get_monitor() === 1 &&
            workspaceOf(secondaryNext) === 1,
        'test windows did not reach their initial placement'
    );

    const seat = Clutter.get_default_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const primaryMonitor = Main.layoutManager.monitors[0];
    const secondaryMonitor = Main.layoutManager.monitors[1];
    assert(primaryMonitor !== undefined, 'primary monitor is unavailable');
    assert(secondaryMonitor !== undefined, 'secondary monitor is unavailable');

    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        primaryMonitor.x + primaryMonitor.width / 2,
        primaryMonitor.y + primaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 0,
        'pointer did not select primary monitor'
    );

    const shellMain = Main as unknown as ShellMainFacade;
    shellMain.overview.hide();
    await waitUntil(
        () => !shellMain.overview.visible,
        'overview did not hide before primary switch'
    );

    const workspaceWindowManager = shellMain.wm;
    assert(workspaceWindowManager._shouldAnimate(), 'workspace animation is disabled');

    const animationController = workspaceWindowManager._workspaceAnimation;
    const nativeAnimate = animationController.animateSwitch;
    const animationObservation: AnimationObservation = {monitors: null};

    animationController.animateSwitch = function (
        from: number,
        to: number,
        direction: Meta.MotionDirection,
        onComplete: () => void
    ): void {
        nativeAnimate.call(this, from, to, direction, onComplete);
        animationObservation.monitors = observeAnimations(this);
    };

    try {
        sendWorkspaceShortcut(keyboard, Clutter.KEY_Right);
        await waitUntil(
            () =>
                shellGlobal.workspace_manager.get_active_workspace_index() === 1 &&
                workspaceOf(secondaryCurrent) === 1 &&
                workspaceOf(secondaryNext) === 2,
            'primary switch did not compensate secondary windows'
        );
    } finally {
        animationController.animateSwitch = nativeAnimate;
    }

    const animatedMonitors = observedAnimations(animationObservation);
    assert(
        animatedMonitors?.length === 2 &&
            hasAnimation(animatedMonitors, 0, true, true) &&
            hasAnimation(animatedMonitors, 1, false, true),
        `expected a moving primary and stationary visible secondary monitor, got ${JSON.stringify(animatedMonitors)}`
    );
    assert(popupMonitor(workspaceWindowManager) === 0, 'workspace popup was not on primary');
    assert(workspaceOf(primaryCurrent) === 0, 'primary switch moved current primary window');
    assert(workspaceOf(primaryNext) === 1, 'primary switch moved next primary window');
    await waitUntil(
        () => animationController._switchData === null,
        'primary workspace animation did not finish'
    );

    Main.activateWindow(primaryCurrent);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 0 &&
            workspaceOf(secondaryCurrent) === 0 &&
            workspaceOf(secondaryNext) === 1,
        'Dash-style primary activation did not preserve the secondary monitor'
    );
    await waitUntil(
        () => animationController._switchData === null,
        'Dash-style primary animation did not finish'
    );

    Main.activateWindow(secondaryNext);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 1 &&
            workspaceOf(primaryCurrent) === 1 &&
            workspaceOf(primaryNext) === 2 &&
            workspaceOf(secondaryNext) === 1,
        'Dash-style secondary activation did not preserve the primary monitor'
    );
    await waitUntil(
        () => animationController._switchData === null,
        'Dash-style secondary animation did not finish'
    );

    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        secondaryMonitor.x + secondaryMonitor.width / 2,
        secondaryMonitor.y + secondaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 1,
        'pointer did not select secondary monitor'
    );

    animationObservation.monitors = null;
    animationController.animateSwitch = function (
        from: number,
        to: number,
        direction: Meta.MotionDirection,
        onComplete: () => void
    ): void {
        nativeAnimate.call(this, from, to, direction, onComplete);
        animationObservation.monitors = observeAnimations(this);
    };

    try {
        sendWorkspaceShortcut(keyboard, Clutter.KEY_Left);
        await waitUntil(
            () =>
                shellGlobal.workspace_manager.get_active_workspace_index() === 0 &&
                workspaceOf(primaryCurrent) === 0 &&
                workspaceOf(primaryNext) === 1 &&
                workspaceOf(secondaryCurrent) === 0 &&
                workspaceOf(secondaryNext) === 1,
            'secondary keyboard switch did not preserve the primary monitor'
        );
    } finally {
        animationController.animateSwitch = nativeAnimate;
    }

    const secondaryAnimation = observedAnimations(animationObservation);
    assert(
        secondaryAnimation?.length === 2 &&
            hasAnimation(secondaryAnimation, 0, false, true) &&
            hasAnimation(secondaryAnimation, 1, true, true),
        `expected a stationary visible primary and moving secondary monitor, got ${JSON.stringify(secondaryAnimation)}`
    );
    assert(popupMonitor(workspaceWindowManager) === 1, 'workspace popup was not on secondary');
    await waitUntil(
        () => animationController._switchData === null,
        'secondary workspace animation did not finish'
    );

    Main.activateWindow(primaryCurrent);
    await waitUntil(() => primaryCurrent.has_focus(), 'primary window did not receive focus');
    assert(
        shellGlobal.display.get_current_monitor() === 1,
        'focus unexpectedly moved the pointer from the secondary monitor'
    );

    sendWorkspaceShortcut(keyboard, Clutter.KEY_Right);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 1 &&
            workspaceOf(primaryCurrent) === 1 &&
            workspaceOf(primaryNext) === 2 &&
            workspaceOf(secondaryCurrent) === 0 &&
            workspaceOf(secondaryNext) === 1,
        'focused primary window overrode the secondary keyboard switch target'
    );
    await waitUntil(
        () => animationController._switchData === null,
        'cross-focused secondary animation did not finish'
    );

    Main.activateWindow(secondaryCurrent);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 0 &&
            workspaceOf(primaryCurrent) === 0 &&
            workspaceOf(primaryNext) === 1 &&
            workspaceOf(secondaryCurrent) === 0 &&
            workspaceOf(secondaryNext) === 1,
        'cross-focused keyboard scenario did not restore its initial placement'
    );

    shellMain.overview.show();
    await waitUntil(() => shellMain.overview.visible, 'overview did not open before desktop swipe');
    shellMain.overview.hide();
    await waitUntil(
        () => !shellMain.overview.visible,
        'overview did not close before desktop swipe'
    );

    animationObservation.monitors = null;
    animationController._swipeTracker.emit('begin', 1);
    animationObservation.monitors = observeAnimations(animationController);
    animationController._swipeTracker.emit('update', 1);
    animationController._swipeTracker.emit('end', 250, 1);
    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        primaryMonitor.x + primaryMonitor.width / 2,
        primaryMonitor.y + primaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 0,
        'focus did not leave the desktop gesture monitor before activation'
    );
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 1 &&
            workspaceOf(primaryCurrent) === 1 &&
            workspaceOf(primaryNext) === 2 &&
            workspaceOf(secondaryCurrent) === 0 &&
            workspaceOf(secondaryNext) === 1,
        'desktop touchpad gesture lost its target after leaving Overview'
    );
    const desktopGestureAnimation = observedAnimations(animationObservation);
    assert(
        desktopGestureAnimation?.length === 2 &&
            hasAnimation(desktopGestureAnimation, 0, false, true) &&
            hasAnimation(desktopGestureAnimation, 1, true, true),
        `expected a stationary visible primary and moving secondary touchpad animation, got ${JSON.stringify(desktopGestureAnimation)}`
    );

    Main.activateWindow(secondaryCurrent);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 0 &&
            workspaceOf(primaryCurrent) === 0 &&
            workspaceOf(primaryNext) === 1 &&
            workspaceOf(secondaryCurrent) === 0 &&
            workspaceOf(secondaryNext) === 1,
        'desktop touchpad scenario did not restore its initial placement'
    );

    shellMain.overview.show();
    await waitUntil(() => shellMain.overview.visible, 'overview did not open');
    await Scripting.sleep(500);
    await Scripting.waitLeisure();

    pointer.notify_discrete_scroll(
        Clutter.get_current_event_time() * 1000,
        Clutter.ScrollDirection.DOWN,
        Clutter.ScrollSource.WHEEL
    );
    await waitUntil(
        () => shellGlobal.workspace_manager.get_active_workspace_index() === 1,
        'overview scroll did not switch the primary monitor'
    );

    const overviewDisplay = shellMain.overview._overview.controls._workspacesDisplay;
    const primaryOverview = overviewWorkspaceView(overviewDisplay, 0);
    const secondaryOverview = overviewWorkspaceView(overviewDisplay, 1);
    assert(
        secondaryOverview._scrollAdjustment.value === 0,
        'secondary overview advanced with the primary monitor'
    );
    assert(
        secondaryOverview._workspaces[0]?.metaWorkspace.index() === 1,
        'secondary overview did not preserve its logical first workspace'
    );

    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        secondaryMonitor.x + secondaryMonitor.width / 2,
        secondaryMonitor.y + secondaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 1,
        'pointer did not select secondary monitor in overview'
    );
    await Scripting.sleep(200);

    // Overview swipes run along the logical workspaces of their monitor.
    overviewDisplay._swipeTracker.emit('begin', 1);
    overviewDisplay._swipeTracker.emit('update', 1);
    assert(
        primaryOverview._scrollAdjustment.value <= 1.01,
        'primary overview followed the secondary touchpad gesture'
    );
    assert(
        Math.abs(secondaryOverview._scrollAdjustment.value - 1) < 0.01,
        'secondary gesture did not advance'
    );

    overviewDisplay._swipeTracker.emit('end', 250, 1);
    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        primaryMonitor.x + primaryMonitor.width / 2,
        primaryMonitor.y + primaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 0,
        'focus did not leave the Overview gesture monitor before activation'
    );
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 2 &&
            workspaceOf(primaryCurrent) === 1 &&
            workspaceOf(primaryNext) === 2 &&
            workspaceOf(secondaryCurrent) === 1 &&
            workspaceOf(secondaryNext) === 2,
        'overview touchpad gesture lost its target monitor'
    );

    // A vertical swipe in the open Overview makes GNOME replace the views without 'showing'.
    shellMain.overview._overview.controls.prepareToEnterOverview();
    const rebuiltOverview = overviewWorkspaceView(overviewDisplay, 1);
    assert(rebuiltOverview !== secondaryOverview, 'GNOME did not rebuild the overview views');
    assert(
        rebuiltOverview._scrollAdjustment !== overviewDisplay._scrollAdjustment,
        'rebuilt overview views were left scrolling together'
    );

    // Closing the Overview mid-swipe interrupts it with a zero-length end at its logical start.
    overviewDisplay._swipeTracker.emit('begin', 0);
    overviewDisplay._swipeTracker.emit('update', 2);
    shellMain.overview.hide();
    assert(
        shellGlobal.workspace_manager.get_active_workspace_index() === 2,
        'interrupted overview swipe activated its logical start as a physical workspace'
    );
    await waitUntil(() => !shellMain.overview.visible, 'overview did not close');
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 0,
        'pointer left the primary monitor'
    );

    // Both monitors are on logical workspace 1, shifted by one against the physical order, so
    // the primary monitor's logical end lies beyond the physical one.
    const switchPrimary = async (key: number, workspace: number): Promise<void> => {
        sendWorkspaceShortcut(keyboard, key);
        await waitUntil(
            () =>
                shellGlobal.workspace_manager.get_active_workspace_index() === workspace &&
                workspaceOf(secondaryNext) === workspace &&
                animationController._switchData === null,
            `primary shortcut did not reach physical workspace ${String(workspace)}`
        );
    };
    await switchPrimary(Clutter.KEY_Right, 3);
    await switchPrimary(Clutter.KEY_Right, 0);
    sendWorkspaceShortcut(keyboard, Clutter.KEY_Right);
    await Scripting.sleep(500);
    assert(
        shellGlobal.workspace_manager.get_active_workspace_index() === 0,
        'shortcut moved past the logical end of the monitor'
    );
    await switchPrimary(Clutter.KEY_Left, 3);
    assert(
        workspaceWindowManager._workspaceSwitcherPopup?._activeWorkspaceIndex === 2,
        'workspace popup did not show the logical workspace'
    );

    // The desktop swipe has the same logical bounds, including across the physical end.
    animationController._swipeTracker.emit('begin', 0);
    const swipeGroup = animationController._switchData?.baseMonitorGroup;
    assert(
        swipeGroup?.progress === 2,
        `desktop swipe did not start at logical workspace 2, got ${String(swipeGroup?.progress)}`
    );
    animationController._swipeTracker.emit('update', 3);
    animationController._swipeTracker.emit('end', 250, 3);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 0 &&
            workspaceOf(secondaryNext) === 0 &&
            animationController._switchData === null,
        'desktop swipe did not reach the logical end of the monitor'
    );

    // A swipe that ends where it began finishes synchronously from the primary group.
    animationController._swipeTracker.emit('begin', 0);
    animationController._swipeTracker.emit('end', 0, 3);
    await waitUntil(
        () => animationController._switchData === null,
        'instant desktop swipe did not finish'
    );

    // A swipe that takes over a running one cancels its activation, so the target it committed
    // must not claim a later switch from another monitor.
    animationController._swipeTracker.emit('begin', 0);
    animationController._swipeTracker.emit('end', 250, 2);
    animationController._swipeTracker.emit('begin', 0);
    animationController._swipeTracker.emit('end', 0, 3);
    await waitUntil(
        () => animationController._switchData === null,
        'swipe taking over a running one did not finish'
    );
    assert(
        shellGlobal.workspace_manager.get_active_workspace_index() === 0,
        'swipe taking over a running one did not cancel its activation'
    );

    const primaryWorkspace = workspaceOf(primaryNext);
    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        secondaryMonitor.x + secondaryMonitor.width / 2,
        secondaryMonitor.y + secondaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 1,
        'pointer did not select secondary monitor after the swipes'
    );
    sendWorkspaceShortcut(keyboard, Clutter.KEY_Left);
    await waitUntil(
        () =>
            shellGlobal.workspace_manager.get_active_workspace_index() === 3 &&
            animationController._switchData === null,
        'secondary shortcut did not reach the cancelled swipe target'
    );
    assert(
        workspaceOf(secondaryNext) === 0 && workspaceOf(primaryNext) === (primaryWorkspace + 3) % 4,
        'cancelled swipe target took the switch away from the secondary monitor'
    );

    // Mutter puts every window it moves at the front of the destination's most-recently-used
    // list. Desktop Icons NG focuses the head of that list after each switch, so moving the
    // inactive monitor's windows in the wrong order raises one the user did not touch last.
    // New windows open on the monitor under the pointer, the secondary one here.
    const olderWindow = await createWindow();
    const recentWindow = await createWindow();
    await waitUntil(
        () =>
            olderWindow.get_monitor() === 1 &&
            recentWindow.get_monitor() === 1 &&
            workspaceOf(olderWindow) === workspaceOf(recentWindow),
        'recency windows did not share a secondary workspace'
    );
    // Focus the window list_windows() reports first, the order the moves used to follow.
    const [listedFirst, listedSecond] = recentWindow
        .get_workspace()
        .list_windows()
        .filter(window => window === olderWindow || window === recentWindow);
    assert(
        listedFirst !== undefined && listedSecond !== undefined,
        'recency windows are missing from their workspace'
    );
    listedFirst.activate(shellGlobal.get_current_time());
    await waitUntil(() => listedFirst.has_focus(), 'recency window did not receive focus');
    // The windows sit on the last workspace, which a switch to the right does not leave.
    const recencyWorkspace = workspaceOf(listedFirst);
    pointer.notify_absolute_motion(
        Clutter.get_current_event_time() * 1000,
        primaryMonitor.x + primaryMonitor.width / 2,
        primaryMonitor.y + primaryMonitor.height / 2
    );
    await waitUntil(
        () => shellGlobal.display.get_current_monitor() === 0,
        'pointer did not select primary monitor for the recency switch'
    );
    sendWorkspaceShortcut(keyboard, Clutter.KEY_Left);
    await waitUntil(
        () =>
            workspaceOf(listedFirst) === recencyWorkspace - 1 &&
            workspaceOf(listedSecond) === recencyWorkspace - 1 &&
            animationController._switchData === null,
        'primary shortcut did not carry the recency windows along'
    );
    const recency = shellGlobal.display.get_tab_list(
        Meta.TabList.NORMAL_ALL,
        shellGlobal.workspace_manager.get_active_workspace()
    );
    assert(
        recency.indexOf(listedFirst) < recency.indexOf(listedSecond),
        "compensation reordered the inactive monitor's most recently used windows"
    );

    await Scripting.waitLeisure();
    await Scripting.destroyTestWindows();
    print(
        'interaction smoke passed: shortcuts, Dash activation, animation, popup, overview scroll and touchpad gestures'
    );
}
