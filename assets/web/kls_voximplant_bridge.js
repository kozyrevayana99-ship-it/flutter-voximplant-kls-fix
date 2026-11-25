/* KLS adapter for the pinned, bundled Voximplant Web SDK 4.15.0-3039. */
(function (root) {
  'use strict';
  const V = root.VoxImplant;
  const client = V.getInstance();
  const calls = new Map(), streams = new Map(), renderers = new Map();
  let listener = null, initPromise = null, nextRenderer = 1;
  let config = {}, nextAudio = true, camera = {width: 480, height: 854, facingMode: 'user'};
  let unlockButton = null;
  const prefix = 'plugins.voximplant.com/';
  const hidden = document.createElement('div');
  hidden.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none';
  hidden.id = 'kls-vox-media';
  document.body.append(hidden);

  function emit(channel, data) {
    if (listener) listener(JSON.stringify({channel: prefix + channel, data}));
  }
  function on(target, events, name, handler) {
    if (events[name] !== undefined) target.on(events[name], handler);
  }
  function callEvent(state, event, data = {}) {
    emit('call_' + state.id, {event, ...data});
  }
  function play(element) {
    const promise = element.play();
    if (promise && promise.catch) promise.catch(showUnlock);
  }
  function showUnlock() {
    if (unlockButton) return;
    const button = document.createElement('button');
    button.textContent = 'Включить звук эфира';
    button.style.cssText = 'position:fixed;bottom:max(90px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);z-index:2147483647;padding:14px 20px;border:0;border-radius:18px;background:#7348ff;color:white;font:16px sans-serif';
    button.addEventListener('click', () => {
      // Each play() runs directly in this user gesture, as required by Safari.
      const results = [...document.querySelectorAll('[data-kls-vox-media]')].map(el => el.play());
      Promise.all(results).then(() => {button.remove(); unlockButton = null;}, () => {});
    });
    unlockButton = button; document.body.append(button);
  }
  function prepareElement(element, local) {
    element.autoplay = true; element.playsInline = true;
    element.setAttribute('playsinline', '');
    element.setAttribute('data-kls-vox-media', '');
    element.muted = !!local;
  }
  function endpointInfo(ep) {
    return {endpointId: ep.id, endpointUserName: ep.userName || '',
      endpointDisplayName: ep.displayName || '', endpointSipUri: ep.sipUri || '',
      endpointPlace: ep.place || 0};
  }
  function registerStream(state, media, endpoint) {
    const id = media.id;
    if (streams.has(id)) return;
    const item = {media, state, endpoint, requested: true, addedAt: Date.now()};
    streams.set(id, item);
    prepareElement(media.element, media.isLocal);
    // Keep audio alive independently of the selected video tile.
    media.render(hidden); play(media.element);
    if (media.kind === 'audio') return;
    callEvent(state, media.isLocal ? 'localVideoStreamAdded' : 'remoteVideoStreamAdded', {
      videoStreamId: id, videoStreamType: media.kind === 'sharing' ? 1 : 0,
      ...(endpoint ? {endpointId: endpoint.id} : {})
    });
    if (!media.isLocal) callEvent(state, 'startReceivingVideoStream', {
      endpointId: endpoint.id, videoStreamId: id
    });
  }
  function removeStream(state, media, endpoint) {
    if (!streams.has(media.id)) return;
    if (media.kind !== 'audio') callEvent(state,
      media.isLocal ? 'localVideoStreamRemoved' : 'remoteVideoStreamRemoved',
      {videoStreamId: media.id, ...(endpoint ? {endpointId: endpoint.id} : {})});
    streams.delete(media.id);
    for (const [id, renderer] of renderers) if (renderer.streamId === media.id) {
      renderer.element.srcObject = null; renderer.element.remove(); renderers.delete(id);
    }
    media.element.pause(); media.element.srcObject = null; media.element.remove();
  }
  function attachEndpoint(state, ep) {
    if (state.endpoints.has(ep.id)) return;
    state.endpoints.set(ep.id, ep);
    callEvent(state, 'endpointAdded', endpointInfo(ep));
    on(ep, V.EndpointEvents, 'InfoUpdated', () => callEvent(state, 'endpointInfoUpdated', endpointInfo(ep)));
    on(ep, V.EndpointEvents, 'RemoteMediaAdded', e => registerStream(state, e.mediaRenderer, ep));
    on(ep, V.EndpointEvents, 'RemoteMediaRemoved', e => removeStream(state, e.mediaRenderer, ep));
    on(ep, V.EndpointEvents, 'RemoteMediaUpdated', e => {
      const media = e.mediaRenderer;
      for (const renderer of renderers.values()) if (renderer.streamId === media.id) renderer.element.srcObject = media.stream;
    });
    on(ep, V.EndpointEvents, 'MediaRenderEnabled', e => {
      const item = streams.get(e.mediaRenderer.id); if (item) item.requested = true;
      if (e.mediaRenderer.kind !== 'audio') callEvent(state, 'startReceivingVideoStream', {endpointId: ep.id, videoStreamId: e.mediaRenderer.id});
    });
    on(ep, V.EndpointEvents, 'MediaRenderDisabled', e => {
      const item = streams.get(e.mediaRenderer.id); if (item) item.requested = false;
      if (e.mediaRenderer.kind !== 'audio') callEvent(state, 'stopReceivingVideoStream', {
        endpointId: ep.id, videoStreamId: e.mediaRenderer.id,
        reason: String(e.reason).toLowerCase().includes('auto') ? 0 : 1
      });
    });
    on(ep, V.EndpointEvents, 'VoiceStart', () => callEvent(state, 'endpointVoiceActivityStarted', {endpointId: ep.id}));
    on(ep, V.EndpointEvents, 'VoiceEnd', () => callEvent(state, 'endpointVoiceActivityStopped', {endpointId: ep.id}));
    for (const media of ep.mediaRenderers || []) registerStream(state, media, ep);
  }
  function bindCall(call) {
    const state = {call, id: call.id(), endpoints: new Map(), issues: {}, receiveIssues: new Map(), closed: false};
    calls.set(state.id, state);
    on(call, V.CallEvents, 'Connected', e => {
      callEvent(state, 'callConnected', {headers: e.headers || {}});
      for (const ep of call.getEndpoints()) attachEndpoint(state, ep);
      for (const media of V.Hardware.StreamManager.get().getLocalMediaRenderers()) registerStream(state, media, null);
    });
    on(call, V.CallEvents, 'EndpointAdded', e => attachEndpoint(state, e.endpoint));
    on(call, V.CallEvents, 'EndpointRemoved', e => {
      const ep = e.endpoint;
      for (const item of [...streams.values()]) if (item.state === state && item.endpoint === ep) removeStream(state, item.media, ep);
      callEvent(state, 'endpointRemoved', {endpointId: ep.id}); state.endpoints.delete(ep.id);
    });
    on(call, V.CallEvents, 'LocalVideoStreamAdded', e => {
      if (e.mediaRenderer) registerStream(state, e.mediaRenderer, null);
      for (const media of V.Hardware.StreamManager.get().getLocalMediaRenderers()) registerStream(state, media, null);
    });
    on(call, V.CallEvents, 'MessageReceived', e => callEvent(state, 'messageReceived', {message: e.text || e.message || ''}));
    on(call, V.CallEvents, 'ProgressToneStop', () => callEvent(state, 'callAudioStarted'));
    on(call, V.CallEvents, 'ICECompleted', () => callEvent(state, 'iceCompleted'));
    on(call, V.CallEvents, 'ICETimeout', () => callEvent(state, 'iceTimeout'));
    const quality = {CodecMismatch: 0, LocalVideoDegradation: 1, HighMediaLatency: 2,
      ICEDisconnected: 3, NoAudioSignal: 4, PacketLoss: 5};
    for (const [name, index] of Object.entries(quality)) on(call, V.CallEvents, 'QualityIssue' + name, e => {
      const rank = typeof e.level === 'number' ? e.level : ['none','minor','major','critical'].indexOf(String(e.level).toLowerCase());
      if (rank >= 0) state.issues[index] = rank;
      // Snapshot is consumed by the existing controller. Do not synthesize
      // native frame/codec event payloads from incompatible browser stats.
    });
    function finish(event, data) {
      if (state.closed) return; state.closed = true;
      callEvent(state, event, data);
      for (const item of [...streams.values()]) if (item.state === state) removeStream(state, item.media, item.endpoint);
      calls.delete(state.id);
      if (calls.size === 0) {
        V.Hardware.StreamManager.get().hideLocalVideo().catch(() => {});
        client.detachRecordingDevice();
        if (unlockButton) {unlockButton.remove(); unlockButton = null;}
      }
    }
    on(call, V.CallEvents, 'Disconnected', e => finish('callDisconnected', {headers: e.headers || {}, answeredElsewhere: false}));
    on(call, V.CallEvents, 'Failed', e => finish('callFailed', {headers: e.headers || {}, code: Number(e.code) || 0, description: e.reason || 'Call failed'}));
    return state;
  }
  function auth(result) {
    if (!result.result) throw {code: result.code === 701 ? 'ERROR_TOKEN_EXPIRED' : 'ERROR_AUTH', message: 'Не удалось войти в эфир'};
    return {displayName: result.displayName || '', ...(result.tokens || {})};
  }
  async function ensureInit(args) {
    if (!initPromise) initPromise = client.init({micRequired: false, videoSupport: true,
      enableTrace: false, showDebugInfo: false, progressTone: false,
      node: V.ConnectionNode['NODE_' + String(args.node || 'Node3').replace('Node','')],
      ...(args.servers ? {serverIp: args.servers} : {}),
      rtcStatsCollectionInterval: 5,
      localVideoContainerId: hidden.id, remoteVideoContainerId: hidden.id,
      allowTurnForConferenceCalls: !!config.forceRelayTraffic});
    await initPromise;
  }
  function getCall(args) {
    const state = calls.get(args.callId);
    if (!state) throw {code: 'ERROR_INVALID_CALL', message: 'Вызов уже завершён'};
    return state;
  }
  async function settings() {
    const manager = V.Hardware.CameraManager.get();
    await manager.setDefaultVideoSettings({frameWidth: camera.width, frameHeight: camera.height,
      facingMode: camera.facingMode === 'user', frameRate: 24});
    for (const state of calls.values()) await manager.setCallVideoSettings(state.call,
      {frameWidth: camera.width, frameHeight: camera.height, facingMode: camera.facingMode === 'user', frameRate: 24});
  }
  function receiveIssues(state) {
    let audio = 0, video = 0;
    for (const [id, item] of streams) {
      if (item.state !== state || item.media.isLocal || !item.requested) continue;
      const kind = item.media.kind === 'audio' ? 'audio' : 'video';
      const tracks = kind === 'audio' ? item.media.stream.getAudioTracks() : item.media.stream.getVideoTracks();
      if (!tracks.length) continue;
      const missing = Date.now() - item.addedAt > 10000 &&
          tracks.every(track => track.readyState === 'live' && track.muted);
      const rank = missing ? 3 : 0;
      if (kind === 'audio') audio = Math.max(audio, rank); else video = Math.max(video, rank);
      if (state.receiveIssues.get(id) !== rank) {
        state.receiveIssues.set(id, rank);
        emit('quality_issues_call_' + state.id, {
          event: kind === 'audio' ? 'VIQualityIssueTypeNoAudioReceive' : 'VIQualityIssueTypeNoVideoReceive',
          issueLevel: rank, endpointId: item.endpoint.id,
          ...(kind === 'audio' ? {audiostreamId: id} : {videostreamId: id})
        });
      }
    }
    return {...state.issues, 6: audio, 7: video};
  }
  async function dispatch(method, args) {
    switch (method) {
      case 'Client.initClient': config = args || {}; return null;
      case 'Client.setWebMediaIntent': nextAudio = args.sendAudio === true; return null;
      case 'Client.getClientState': {
        const state = client.getClientState();
        const names = {DISCONNECTED: 'Disconnected', CONNECTING: 'Connecting',
          CONNECTED: 'Connected', RECONNECTING: 'Reconnecting',
          LOGGING_IN: 'LoggingIn', LOGGED_IN: 'LoggedIn'};
        const value = names[state] || ['Disconnected','Connecting','Connected','Reconnecting','LoggingIn','LoggedIn'][state];
        if (!value) throw {code: 'ERROR_WEB_STATE', message: 'Неизвестное состояние подключения'};
        return value;
      }
      case 'Client.connect': {
        await ensureInit(args);
        // The pinned SDK's public config object is read by each connect().
        // Apply the caller's gateway retry to the actual SDK connection.
        const current = client.config();
        current.serverIp = args.servers || undefined;
        current.node = V.ConnectionNode['NODE_' + String(args.node || 'Node3').replace('Node','')];
        await client.connect(); return null;
      }
      case 'Client.disconnect': await client.disconnect(); return null;
      case 'Client.login': return auth(await client.login(args.username, args.password));
      case 'Client.loginWithToken': return auth(await client.loginWithToken(args.username, args.token));
      case 'Client.loginWithKey': return auth(await client.loginWithOneTimeKey(args.username, args.hash));
      case 'Client.requestOneTimeKey': {
        const result = await client.requestOneTimeLoginKey(args);
        if (!result.key) throw {code: 'ERROR_AUTH', message: 'Не удалось получить ключ входа'};
        return result.key;
      }
      case 'Client.tokenRefresh': return auth(await client.tokenRefresh(args.username, args.refreshToken));
      case 'Client.call': {
        await settings();
        const microphone = await client.attachRecordingDevice();
        microphone.enabled = nextAudio;
        const options = {number: args.number, video: {sendVideo: args.sendVideo, receiveVideo: args.receiveVideo},
          customData: args.customData || undefined, extraHeaders: args.extraHeaders || undefined,
          simulcast: args.enableSimulcast === true, H264first: args.videoCodec === 'VIVideoCodec.H264'};
        const state = bindCall(args.conference ? client.callConference(options) : client.call(options));
        if (!nextAudio) state.call.muteMicrophone();
        return {callId: state.id};
      }
      case 'Call.hangupCall': await getCall(args).call.hangup(args.headers || {}); return null;
      case 'Call.sendAudioForCall': {
        const call = getCall(args).call;
        if (args.enable) call.unmuteMicrophone(); else call.muteMicrophone();
        return null;
      }
      case 'Call.sendVideoForCall': {
        const state = getCall(args); await state.call.sendVideo(args.enable);
        if (args.enable) {
          const media = await V.Hardware.StreamManager.get().showLocalVideo(false);
          if (media) registerStream(state, media, null);
        } else {
          for (const item of [...streams.values()]) if (item.state === state && item.media.isLocal) removeStream(state, item.media, null);
        }
        return null;
      }
      case 'Call.sendMessageForCall': getCall(args).call.sendMessage(args.message); return null;
      case 'Call.getCallDuration': return Math.floor(getCall(args).call.getCallDuration() / 1000);
      case 'Call.receiveVideoForCall': getCall(args).call.showRemoteVideo(true); return null;
      case 'Call.getCurrentQualityIssues': return receiveIssues(getCall(args));
      case 'Camera.setCameraResolution': camera.width = args.width; camera.height = args.height; if (initPromise) await settings(); return null;
      case 'Camera.selectCamera': camera.facingMode = args.cameraType === 0 ? 'environment' : 'user'; if (initPromise) await settings(); return null;
      case 'AudioDevice.getAudioDevices': return [2];
      case 'AudioDevice.getActiveDevice': return 2;
      case 'AudioDevice.selectAudioDevice': return null; // Browser/OS owns output routing.
      case 'VideoStream.addVideoRenderer': {
        const item = streams.get(args.streamId);
        if (!item) throw {code: 'ERROR_INVALID_ARGUMENTS', message: 'Видеопоток недоступен'};
        const id = nextRenderer++, element = document.createElement('video');
        element.srcObject = item.media.stream;
        prepareElement(element, true); // Audio is played exactly once by SDK renderer.
        element.style.cssText = 'width:100%;height:100%;object-fit:contain;background:black';
        if (item.media.isLocal && camera.facingMode === 'user') element.style.transform = 'scaleX(-1)';
        renderers.set(id, {element, streamId: args.streamId});
        function size() {emit('renderer_' + id, {event: 'resolutionChanged', width: element.videoWidth,
          height: element.videoHeight, aspectRatio: element.videoHeight ? element.videoWidth / element.videoHeight : 1,
          rotation: 0, textureId: id});}
        element.addEventListener('resize', size); element.addEventListener('loadeddata', size);
        play(element); return {textureId: id};
      }
      case 'VideoStream.removeVideoRenderer':
        for (const [id, renderer] of renderers) if (renderer.streamId === args.streamId) {
          renderer.element.srcObject = null; renderer.element.remove(); renderers.delete(id);
        }
        return null;
      case 'VideoStream.startReceivingRemoteVideoStream':
      case 'VideoStream.stopReceivingRemoteVideoStream': {
        const item = streams.get(args.streamId);
        if (!item) throw {code: 'ERROR_INVALID_ARGUMENTS', message: 'Видеопоток недоступен'};
        item.requested = method.includes('startReceiving');
        if (item.requested) item.media.enable(); else item.media.disable();
        return null;
      }
      case 'VideoStream.requestVideoSizeRemoteVideoStream': {
        const item = streams.get(args.streamId);
        if (!item) throw {code: 'ERROR_INVALID_ARGUMENTS', message: 'Видеопоток недоступен'};
        await item.media.requestVideoSize(args.width, args.height); return null;
      }
      default: throw {code: 'ERROR_WEB_UNSUPPORTED', message: 'Функция недоступна в браузере'};
    }
  }
  const clientEvents = {ConnectionEstablished: 'connectionEstablished', ConnectionClosed: 'connectionClosed',
    Reconnecting: 'reconnecting', Reconnected: 'reconnected'};
  for (const [name, event] of Object.entries(clientEvents)) on(client, V.Events, name,
    () => emit('connection_events', {event}));
  const manager = V.Hardware.StreamManager.get();
  on(manager, V.Hardware.HardwareEvents, 'MediaRendererAdded', e => {
    if (e.renderer.isLocal) for (const state of calls.values()) registerStream(state, e.renderer, null);
  });
  on(manager, V.Hardware.HardwareEvents, 'MediaRendererRemoved', e => {
    if (e.renderer.isLocal) for (const state of calls.values()) removeStream(state, e.renderer, null);
  });
  on(manager, V.Hardware.HardwareEvents, 'MediaRendererUpdated', e => {
    for (const renderer of renderers.values()) if (renderer.streamId === e.renderer.id) renderer.element.srcObject = e.renderer.stream;
  });
  root.KlsVoxWeb = {
    listen(callback) {listener = callback;},
    rendererElement(id) {return renderers.get(id).element;},
    subscribed(name) {
      const match = name.match(/renderer_(\d+)$/);
      if (match && renderers.has(Number(match[1]))) {
        const id = Number(match[1]), el = renderers.get(id).element;
        emit('renderer_' + id, {event: 'resolutionChanged', width: el.videoWidth,
          height: el.videoHeight, aspectRatio: el.videoHeight ? el.videoWidth / el.videoHeight : 1,
          rotation: 0, textureId: id});
      }
    },
    async invoke(method, encoded) {
      try {return JSON.stringify({result: await dispatch(method, JSON.parse(encoded))});}
      catch (error) {return JSON.stringify({error: {code: error.code || 'ERROR_WEB_SDK',
        message: 'Не удалось выполнить действие эфира в браузере'}});}
    }
  };
})(globalThis);
