const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const [sourcePath, input, output, nonce, ownerPid, pipeId, delayOpen] = process.argv.slice(2);
if (Number(delayOpen) > 0) {
  const open = fs.promises.open.bind(fs.promises);
  let count = 0;
  fs.promises.open = async (filePath, ...arguments_) => {
    if (!String(filePath).endsWith('delayed.webm')) return open(filePath, ...arguments_);
    const current = ++count;
    fs.writeFileSync(input + '.media-open-started', String(current));
    await new Promise(resolve => setTimeout(resolve, Number(delayOpen)));
    const file = await open(filePath, ...arguments_);
    const close = file.close.bind(file);
    file.close = async (...parameters) => {
      const result = await close(...parameters);
      fs.writeFileSync(input + '.media-open-closed', String(current));
      return result;
    };
    return file;
  };
}
fs.writeFileSync(input, JSON.stringify({contractVersion: 2, pid: process.pid,
  ownerPid: Number(ownerPid), nonce, pipeName: `CoSkin-${process.pid}-${pipeId}`, created: Date.now()}));
const start = vm.runInThisContext('(' + fs.readFileSync(sourcePath, 'utf8') + ')');
const waits = new Map();
let windowEvaluations = 0, functionCalls = 0, functionAttempts = 0, windowGeneration = 1;
let forcedProtocolFailures = 0, forcedProtocolMessage = 'Could not find object with given id';
let secondWindow = false, receivedSummaries = 0;
let secondRefresh = 'deferred', refreshCount = 0;
let windowDelay = 0, callDelay = 0, preparingWindow = false;
let compatibilityDeliveries = 0;
let compatibilityFailure = '';
const rendererContext = vm.createContext({window: {
  __fixtureWait(key, value) {
    if (waits.has(key)) throw Error('Duplicate fixture binding');
    const waiting = new Promise(resolve => waits.set(key, () => resolve(value)));
    globalThis.__coskinRendererEvent(JSON.stringify({id: 1, method: 'Runtime.bindingCalled',
      params: {name: '__coskinRequest', payload: JSON.stringify({op: 'invoke-fixture', key})}}));
    return waiting;
  },
  __fixtureReply(key) {
    const resolve = waits.get(key);
    waits.delete(key);
    resolve?.();
    return Boolean(resolve);
  },
}});
let worldContext = 0, worldsCreated = 0;
// Window 3 runs real JavaScript worlds, like a Chromium renderer seen through
// the native bridge: a page world, CoSkin worlds created on demand, a binding
// that reports its calling context, debugger re-attachment and navigation.
const proxyDisabled = new Set();
const world3 = (() => {
  let nextContext = 500;
  const state = {attach: 1, fetch: true, runtimeEnables: 0, bindings: [], isolationFailures: 0,
    navigateBefore: null, navigations: 0};
  const makeWorld = (name) => {
    const context = {setTimeout, clearTimeout, console, document: {documentElement: {lang: 'ko'}}, navigator: {language: 'ko-KR'}};
    context.window = context;
    vm.createContext(context);
    const id = ++nextContext;
    return {id, name, context, alive: true};
  };
  let page = makeWorld('');
  let worlds = new Map();
  const installBinding = (world) => {
    const binding = state.bindings.find((entry) => entry.attach === state.attach &&
      (entry.executionContextName === undefined || entry.executionContextName === world.name));
    if (!binding) { delete world.context.__coskinRequest; return; }
    world.context.__coskinRequest = (payload) => globalThis.__coskinRendererEvent(JSON.stringify({id: 3, method: 'Runtime.bindingCalled',
      params: {name: binding.name, payload: String(payload), executionContextId: world.id}}));
  };
  const navigate = () => {
    for (const world of worlds.values()) world.alive = false;
    worlds = new Map();
    page.alive = false;
    page = makeWorld('');
    installBinding(page);
    state.navigations++;
  };
  const evaluate = async (world, expression) => {
    try {
      let value = vm.runInContext(expression, world.context);
      if (value && typeof value.then === 'function') value = await value;
      return value === undefined ? {result: {type: 'undefined'}} : {result: {value: JSON.parse(JSON.stringify(value))}};
    } catch (error) {
      return {result: {type: 'object'}, exceptionDetails: {text: 'Uncaught', exception: {type: 'object', description: String(error?.message ?? error)}}};
    }
  };
  const command = async (method, parameters) => {
    switch (method) {
      case 'Runtime.enable': state.runtimeEnables++; return {};
      case 'Runtime.addBinding':
        state.bindings.push({...parameters, attach: state.attach});
        installBinding(page);
        for (const world of worlds.values()) installBinding(world);
        return {};
      case 'Page.getFrameTree':
        if (state.isolationFailures > 0) { state.isolationFailures--; throw Error('Renderer is busy'); }
        return {frameTree: {frame: {id: 'fixture-frame-3'}}};
      case 'Page.createIsolatedWorld': {
        if (parameters.worldName !== 'CoSkin' || parameters.grantUniveralAccess !== false) throw Error('Invalid isolated world request');
        const world = makeWorld(parameters.worldName);
        worlds.set(world.id, world);
        installBinding(world);
        return {executionContextId: world.id};
      }
      case 'Runtime.evaluate': {
        const world = parameters.contextId === undefined ? page : worlds.get(parameters.contextId);
        if (!world?.alive) throw Error('Cannot find context with specified id');
        const expression = String(parameters.expression);
        if (state.navigateBefore && expression.includes(state.navigateBefore)) { state.navigateBefore = null; navigate(); throw Error('Execution context was destroyed.'); }
        if (expression === 'window' && parameters.returnByValue === false) return {result: {type: 'object', objectId: 'w3-' + world.id}};
        return evaluate(world, expression);
      }
      case 'Runtime.callFunctionOn': {
        const world = [...worlds.values(), page].find((candidate) => 'w3-' + candidate.id === parameters.objectId);
        if (!world?.alive) throw Error('Could not find object with given id');
        const callable = vm.runInContext('(' + parameters.functionDeclaration + ')', world.context);
        try {
          const value = await callable.apply(world.context, parameters.arguments.map((argument) => argument.value));
          return value === undefined ? {result: {type: 'undefined'}} : {result: {value: JSON.parse(JSON.stringify(value))}};
        } catch (error) {
          return {result: {type: 'undefined'}, exceptionDetails: {text: String(error.message), exception: {description: String(error.message)}}};
        }
      }
      default: throw Error('Unsupported CoSkin debugger command');
    }
  };
  // Test controls, evaluated through window 1.
  const control = (expression) => {
    const [, action, argument] = /^fixture-w3:([a-z-]+)(?::(.*))?$/.exec(expression) ?? [];
    switch (action) {
      case 'isolation-failures': state.isolationFailures = Number(argument); return true;
      case 'navigate-before': state.navigateBefore = argument; return true;
      case 'navigate': navigate(); return true;
      // Another debugger took the window and gave it back: the bindings of the
      // previous attachment are gone; the bridge attaches again on demand.
      case 'reattach':
        state.attach++;
        for (const world of [page, ...worlds.values()]) installBinding(world);
        return state.attach;
      case 'foreign-binding':
        globalThis.__coskinRendererEvent(JSON.stringify({id: 3, method: 'Runtime.bindingCalled',
          params: {name: '__coskinRequest', payload: JSON.stringify({op: 'ping', requestId: 'foreign'}), executionContextId: page.id}}));
        return page.id;
      case 'page-binding': return typeof page.context.__coskinRequest;
      case 'world-binding': return [...worlds.values()].filter((world) => world.alive && typeof world.context.__coskinRequest === 'function').length;
      case 'state': return {runtimeEnables: state.runtimeEnables, navigations: state.navigations,
        bindings: state.bindings.map((binding) => ({name: binding.name, context: binding.executionContextName ?? null, attach: binding.attach})),
        worlds: [...worlds.values()].filter((world) => world.alive).map((world) => ({id: world.id, document: world.context.__coskinDocument ?? null,
          injected: !!world.context.__coskin, ready: world.context.__coskinReadyState ?? null, host: world.context.__coskinHostVersion ?? null,
          confirmations: world.context.__fixtureConfirmations ?? 0, backend: world.context.__coskinMediaBackend ?? null,
          injections: world.context.__fixtureInjected ?? 0,
          hotfixDocument: world.context.__fixtureHotfixDocument ?? null})),
        pageCoSkin: typeof page.context.__coskin};
      default: throw Error('Unknown world fixture control');
    }
  };
  return {state, command, control, attachState: () => ({generation: state.attach, fetch: state.fetch})};
})();
start(input, output, () => {
  globalThis.__coskinRendererBridge = {
    list() {
      const targets = [{id: '1', type: 'page', url: 'app://-/index.html'}];
      if (secondWindow) targets.push({id: '2', type: 'page', url: 'app://-/index.html'});
      return targets;
    },
    mediaProxyHost: 'https://coskin-media.invalid/media/',
    attachState(id) { return id === 3 ? world3.attachState() : null; },
    proxyReady(id) { return !proxyDisabled.has(id); },
    async command(id, method, parameters) {
      if (id === 3) return world3.command(method, parameters);
      if (id === 2) {
        if (!secondWindow) throw Error('target closed while handling command');
        if (method === 'Runtime.evaluate') {
          if (parameters.expression === 'window.__coskin?.refreshDecorations()') {
            if (secondRefresh === 'stalled') return new Promise(() => {});
            return {result: {value: secondRefresh === 'deferred'}};
          }
          if (parameters.expression === 'fixture-close-during-command') {
            secondWindow = false;
            throw Error('target closed while handling command');
          }
          if (parameters.expression === 'fixture-stalled-renderer') return new Promise(() => {});
          return {result: {value: parameters.expression}};
        }
        if (method === 'Runtime.enable') return {};
        throw Error('Unsupported second-window command');
      }
      if (id !== 1) throw Error('Unknown window');
      if (method === 'Page.getFrameTree') return {frameTree: {frame: {id: 'fixture-main-frame'}}};
      if (method === 'Page.createIsolatedWorld') {
        if (parameters.frameId !== 'fixture-main-frame' || parameters.worldName !== 'CoSkin' || parameters.grantUniveralAccess !== false)
          throw Error('Invalid isolated world request');
        worldsCreated++;
        worldContext = 1000 + worldsCreated;
        return {executionContextId: worldContext};
      }
      if (method === 'Runtime.evaluate') {
        // A document guard prefix: this fixture page is always that document.
        const guard = /^if\(window\.__coskinDocument!=="([a-f0-9]{32})"\)throw new Error\("coskin-document-changed"\);/.exec(parameters.expression);
        const expression = guard ? parameters.expression.slice(guard[0].length) : parameters.expression;
        if (parameters.contextId !== undefined && parameters.contextId !== worldContext)
          throw Error('Cannot find context with specified id');
        if (expression === 'fixture-world-echo') return {result: {value: {context: parameters.contextId ?? null, worldsCreated}}};
        // A page reload destroys every isolated world of the old document.
        if (expression === 'fixture-world-reload') { worldContext = -1; return {result: {value: true}}; }
        if (expression === 'fixture-compatibility-count') return {result: {value: compatibilityDeliveries}};
        if (expression.startsWith('fixture-compatibility-mode:')) { compatibilityFailure = expression.split(':')[1]; return {result: {value: true}}; }
        if (expression.startsWith('window.__coskinCompatibilityHotfix=')) {
          compatibilityDeliveries++;
          const marker = ';(window.__coskin?.receiveCompatibility?.(';
          const policy = JSON.parse(expression.slice('window.__coskinCompatibilityHotfix='.length, expression.indexOf(marker)));
          const ack = {policy: policy?.id ?? null, document: guard?.[1] ?? '0123456789abcdef0123456789abcdef'};
          if (compatibilityFailure === 'busy') return {result: {value: {applied: false, reason: 'busy', ...ack}}};
          const failure = compatibilityFailure; compatibilityFailure = '';
          if (failure === 'transport') throw Error('target closed while applying compatibility');
          if (failure === 'render') return {result: {value: {applied: false, reason: 'render', ...ack}}};
          // A reloading page has no controller yet: the call yields null.
          if (failure === 'missing') return {result: {value: null}};
          return {result: {value: {applied: true, ...ack}}};
        }
        if (expression.startsWith('fixture-refresh-second:')) { secondRefresh = expression.split(':')[1]; return {result: {value: true}}; }
        if (expression === 'fixture-refresh-count') return {result: {value: refreshCount}};
        if (expression === 'window.__coskin?.refreshDecorations()') { refreshCount++; return {result: {value: true}}; }
        if (expression === 'fixture-window-preparing') return {result: {value: preparingWindow}};
        const delays = /^fixture-invoke-delays:(\d+):(\d+)$/.exec(expression);
        if (delays) { windowDelay = Number(delays[1]); callDelay = Number(delays[2]); return {result: {value: true}}; }
        if (expression === 'fixture-competing-owner') {
          const competingInput = input + '.competing-owner';
          const competingOutput = output + '.competing-owner';
          const originalOwner = globalThis.__coskinNativeEndpoint.ownerPid;
          fs.writeFileSync(competingInput, JSON.stringify({contractVersion: 2, pid: process.pid,
            ownerPid: process.pid, nonce: crypto.randomBytes(32).toString('hex'),
            pipeName: `CoSkin-${process.pid}-${crypto.randomBytes(16).toString('hex')}`, created: Date.now()}));
          await start(competingInput, competingOutput, () => { throw Error('Competing owner must not install a bridge'); });
          const refused = JSON.parse(fs.readFileSync(competingOutput, 'utf8'));
          return {result: {value: {refused: Boolean(refused.error), ownerPreserved: globalThis.__coskinNativeEndpoint.ownerPid === originalOwner}}};
        }
        if (expression === 'fixture-enable-second-window') { secondWindow = true; return {result: {value: true}}; }
        if (expression.startsWith('fixture-w3:')) return {result: {value: world3.control(expression)}};
        const proxyToggle = /^fixture-proxy-disabled:(\d+):(on|off)$/.exec(expression);
        if (proxyToggle) { if (proxyToggle[2] === 'on') proxyDisabled.add(Number(proxyToggle[1])); else proxyDisabled.delete(Number(proxyToggle[1])); return {result: {value: true}}; }
        const proxyTarget = /^fixture-proxy-target:([a-f0-9]{64}):(\d+)$/.exec(expression);
        if (proxyTarget) return {result: {value: globalThis.__coskinNativeEndpoint.proxyTarget(proxyTarget[1], Number(proxyTarget[2]))}};
        if (expression === 'fixture-summary-count') return {result: {value: receivedSummaries}};
        if (expression.startsWith('window.__coskin?.receiveSummary(')) { receivedSummaries++; return {result: {value: true}}; }
        if (expression === 'window' && parameters.returnByValue === false) {
          preparingWindow = true;
          try { if (windowDelay) await new Promise(resolve => setTimeout(resolve, windowDelay)); }
          finally { preparingWindow = false; }
          windowEvaluations++;
          return {result: {type: 'object', objectId: `fixture-window-${windowGeneration}`}};
        }
        if (expression === 'window-object-stats') return {result: {value: {windowEvaluations, functionCalls, functionAttempts}}};
        const injectedFailure = /^fixture-protocol-failure:([12]):(object|context|other)$/.exec(expression);
        if (injectedFailure) {
          forcedProtocolFailures = Number(injectedFailure[1]);
          forcedProtocolMessage = injectedFailure[2] === 'object' ? 'Could not find object with given id' :
            injectedFailure[2] === 'context' ? 'Cannot find context with specified id' : 'Unrelated debugger protocol failure';
          return {result: {value: true}};
        }
        if (expression === 'await-binding') {
          const promise = new Promise(resolve => waits.set('binding', resolve));
          globalThis.__coskinRendererEvent(JSON.stringify({id: 1, method: 'Runtime.bindingCalled', params: {name: '__coskinRequest', payload: '{}'}}));
          await promise;
          return {result: {value: 'binding-resolved'}};
        }
        if (expression === 'reply-binding') waits.get('binding')?.();
        return {result: {value: expression}};
      }
      if (method === 'Runtime.callFunctionOn') {
        if (callDelay) await new Promise(resolve => setTimeout(resolve, callDelay));
        functionAttempts++;
        if (forcedProtocolFailures > 0) {
          forcedProtocolFailures--;
          if (forcedProtocolMessage !== 'Unrelated debugger protocol failure') windowGeneration++;
          throw Error(forcedProtocolMessage);
        }
        if (parameters.objectId !== `fixture-window-${windowGeneration}`) throw Error('Could not find object with given id');
        if (parameters.awaitPromise !== true || parameters.returnByValue !== true ||
            !Array.isArray(parameters.arguments) || parameters.arguments.some(argument =>
              !argument || !Object.prototype.hasOwnProperty.call(argument, 'value')))
          throw Error('Invalid typed function call');
        const callable = vm.runInContext('(' + parameters.functionDeclaration + ')', rendererContext);
        if (typeof callable !== 'function') throw Error('Invalid function declaration');
        functionCalls++;
        try {
          const value = await callable.apply(rendererContext.window, parameters.arguments.map(argument => argument.value));
          return {result: {value}};
        } catch (error) {
          // Executed JS errors are CDP exceptionDetails, never pipe protocol errors.
          return {result: {type: 'undefined'}, exceptionDetails: {text: String(error.message),
            exception: {type: 'object', subtype: 'error', description: String(error.message)}}};
        }
      }
      if (method !== 'Runtime.enable') throw Error('Unsupported test command');
      return {};
    },
    detach(id) { globalThis.__coskinNativeEndpoint?.releaseOwner?.(id); },
    dispose() { delete globalThis.__coskinRendererBridge; },
  };
  return true;
});
// Keep only this disposable test process alive; the real bridge has no ref'ed timer.
setInterval(() => {}, 1000);
