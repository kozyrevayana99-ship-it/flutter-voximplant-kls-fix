const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const bridge = fs.readFileSync(process.env.KLS_BRIDGE || path.join(__dirname, '../assets/web/kls_voximplant_bridge.js'), 'utf8');
const vendor = fs.readFileSync(path.join(__dirname, '../assets/web/voximplant.min.js'), 'utf8');
const attachBody = vendor.match(/attachRecordingDevice\(e,t\)\{(.+?)\}detachRecordingDevice\(/);
assert.ok(attachBody, 'Review the actual runtime contract when upgrading the bundled SDK');
// Execute the vendor method itself, not the misleading Promise<Track> signature.
const vendorAttach = new Function('_', 'return function(e,t){'+attachBody[1]+'}')( {
  LogManager:{get:()=>({writeMessage(){}})},LogCategory:{CLIENT:0},LogLevel:{ERROR:0}
});

class Emitter {
  constructor() {this.handlers = new Map();}
  on(name, handler) {if (!this.handlers.has(name)) this.handlers.set(name, []); this.handlers.get(name).push(handler);}
  fire(name, event = {}) {for (const handler of this.handlers.get(name) || []) handler(event);}
}
function fixture() {
  let now = 0;
  const events = new Proxy({}, {get: (_, key) => key});
  const received = [], commands = [], elements = [];
  class Element extends Emitter {
    constructor(tag) {super(); this.tagName = tag; this.style = {}; this.videoWidth = 320; this.videoHeight = 240; this.children = []; elements.push(this);}
    setAttribute() {}
    addEventListener(name, handler) {this.on(name, handler);}
    append(element) {this.children.push(element);}
    remove() {this.removed = true;}
    play() {this.played = true; return Promise.resolve();}
    pause() {this.paused = true;}
  }
  const body = new Element('body');
  const streamManager = new Emitter();
  streamManager.getLocalMediaRenderers = () => streamManager.local ? [streamManager.local] : [];
  streamManager.hideLocalVideo = async () => {commands.push(['hideLocalVideo']);};
  streamManager.showLocalVideo = async () => streamManager.local;
  const camera = {setDefaultVideoSettings: async args => commands.push(['defaultVideo', args]),
    setCallVideoSettings: async (_, args) => commands.push(['callVideo', args])};
  class Renderer {
    constructor(id, kind, local) {this.id = id; this.kind = kind; this.isLocal = local; this.element = new Element(kind === 'audio' ? 'audio' : 'video');
      const track = {muted: false, readyState: 'live'};
      this.track = track; this.stream = {getAudioTracks: () => kind === 'audio' ? [track] : [], getVideoTracks: () => kind !== 'audio' ? [track] : []};}
    render(parent) {parent.append(this.element);}
    enable() {commands.push(['enable', this.id]);}
    disable() {commands.push(['disable', this.id]);}
    async requestVideoSize(w,h) {commands.push(['videoSize',w,h]);}
  }
  class Endpoint extends Emitter {
    constructor() {super(); this.id='peer'; this.userName='peer-user'; this.displayName='Тест'; this.place=1; this.mediaRenderers=[];}
  }
  class Call extends Emitter {
    fire(name, event = {}) {if (name === 'Connected' || name === 'ICECompleted') this.ready = true; super.fire(name,event);}
    id() {return 'test-call';}
    getEndpoints() {return [];}
    muteMicrophone() {if (!this.ready) throw new TypeError('peerConnection is undefined'); commands.push(['mute']);}
    unmuteMicrophone() {if (!this.ready) throw new TypeError('peerConnection is undefined'); commands.push(['unmute']);}
    async sendVideo(enabled) {commands.push(['sendVideo',enabled]);}
    hangup() {this.fire('Disconnected', {headers: {}});}
    sendMessage(text) {commands.push(['message',text]);}
    getCallDuration() {return 3200;}
  }
  const sdk = new Emitter(); let state = 0;
  const sdkConfig = {};
  sdk.config = () => sdkConfig;
  sdk.getClientState = () => state;
  sdk.setTestState = value => {state=value;};
  sdk.init = async args => {commands.push(['init', args]);};
  sdk.connect = async () => {state=2;}; sdk.disconnect = async () => {state=0; sdk.fire('ConnectionClosed');};
  sdk.loginWithToken = async () => {state=5;return {result:true, displayName:'Яна', tokens:{accessToken:'test',accessExpire:10,refreshToken:'test',refreshExpire:20}};};
  sdk.tokenRefresh = async (u,t) => {commands.push(['refresh',u,t]);return {result:true,tokens:{accessToken:'new'}};};
  // The actual bundled 4.15.0-3039 runtime returns void, despite its .d.ts.
  sdk.attachRecordingDevice = (...args) => {commands.push(['deprecatedAttach']);return vendorAttach(...args);};
  sdk.makeAudioTrack = () => {
    const track = {kind:'audio',enabled:true,readyState:'live'};
    if (sdk.audioMediaTrackTransform) sdk.audioMediaTrackTransform(track);
    return track;
  };
  sdk.detachRecordingDevice = () => commands.push(['detachMic']);
  sdk.callConference = args => {commands.push(['conference',args]);sdk.lastCall = new Call();return sdk.lastCall;};
  sdk.call = sdk.callConference;
  const sandbox = {document:{body,createElement:tag=>new Element(tag),querySelectorAll:()=>elements.filter(e=>!e.removed && ['video','audio'].includes(e.tagName))},
    VoxImplant:{getInstance:()=>sdk,Events:events,CallEvents:events,EndpointEvents:events,
      ConnectionNode:{NODE_3:'NODE_3'},Hardware:{StreamManager:{get:()=>streamManager},
        CameraManager:{get:()=>camera},HardwareEvents:events}},
    Date:class extends Date {static now(){return now;}},Promise};
  vm.createContext(sandbox); vm.runInContext(bridge,sandbox);
  sandbox.KlsVoxWeb.listen(text=>received.push(JSON.parse(text)));
  async function invoke(method,args=null) {const result=JSON.parse(await sandbox.KlsVoxWeb.invoke(method,JSON.stringify(args)));if (result.error) throw result.error;return result.result;}
  return {invoke,sdk,commands,received,streamManager,Renderer,Endpoint,bridge:sandbox.KlsVoxWeb,
    elapse:ms=>{now+=ms;},elements};
}
let count=0;
async function test(name,body){await body();console.log('PASS '+name);count++;}
(async()=>{
  await test('actual bundled deprecated API returns void, not a microphone track',async()=>{
    let callback='not called';assert.equal(vendorAttach(value=>{callback=value;}),undefined);assert.equal(callback,null);
  });
  await test('actual vendor sender pipeline keeps the SDK-owned audio label readable',async()=>{
    const f=fixture();await f.invoke('Client.setWebMediaIntent',{sendAudio:false});await f.invoke('Client.call',{conference:true});
    const track={id:'audio-track',kind:'audio',label:'Synthetic microphone',enabled:true,readyState:'live'};
    const transceiver={sender:{track,replaceTrack:async next=>{transceiver.sender.track=next;}}};
    const method=vendor.slice(vendor.indexOf('updateSenderTrackTransformers(){'),vendor.indexOf('manageLayers(e){'));
    const pipeline=new Function('p','C','T','f','return ({'+method+'})')(
      {Client:{getInstance:()=>f.sdk}},{default:{StreamManager:{get:()=>({_getScreenSharing:()=>[],updateLocalVideo(){}})}}},new Map(),{MediaRendererKind:{Video:'video'}});
    pipeline.updateSenderTrackTransformers.call({_call:{},impl:{getTransceivers:()=>[transceiver]}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.doesNotThrow(()=>transceiver.sender.track.label);
    assert.equal(transceiver.sender.track.label,'Synthetic microphone');assert.equal(transceiver.sender.track.enabled,false);
  });
  await test('authentication preserves tokens and conference custom data',async()=>{
    const f=fixture();await f.invoke('Client.initClient',{});await f.invoke('Client.connect',{node:'Node3'});
    const auth=await f.invoke('Client.loginWithToken',{username:'user',token:'test'});
    assert.equal(auth.accessToken,'test');
    const data=await f.invoke('Client.call',{number:'room',conference:true,customData:'room-metadata',sendVideo:true,receiveVideo:true,enableSimulcast:false});
    assert.equal(data.callId,'test-call');assert.equal(f.commands.find(x=>x[0]==='conference')[1].customData,'room-metadata');
  });
  await test('muted prejoin microphone stays muted before call events',async()=>{
    const f=fixture();await f.invoke('Client.setWebMediaIntent',{sendAudio:false});
    await f.invoke('Client.call',{number:'room',conference:true});
    const track = f.sdk.makeAudioTrack(); assert.equal(track.enabled,false);
    assert.ok(!f.commands.some(x=>x[0]==='mute'));
    f.sdk.lastCall.fire('Connected');
    assert.equal(f.commands.at(-1)[0],'mute');
    await f.invoke('Call.sendAudioForCall',{callId:'test-call',enable:true});
    assert.equal(f.commands.at(-1)[0],'unmute');
  });
  await test('camera dimensions and front/back selection use documented SDK parameters',async()=>{
    const f=fixture();await f.invoke('Camera.selectCamera',{cameraType:0});
    await f.invoke('Camera.setCameraResolution',{width:360,height:640});
    await f.invoke('Client.call',{number:'room',conference:true});
    const params=f.commands.find(x=>x[0]==='defaultVideo')[1];
    assert.equal(params.frameWidth,360);assert.equal(params.facingMode,false);
  });
  await test('all microphone/camera prejoin combinations create calls without deprecated attach',async()=>{
    for (const microphone of [false,true]) for (const video of [false,true]) {
      const f=fixture();await f.invoke('Client.setWebMediaIntent',{sendAudio:microphone});
      await f.invoke('Client.call',{number:'room',conference:true,sendVideo:video,receiveVideo:true});
      assert.equal(f.commands.find(x=>x[0]==='conference')[1].video.sendVideo,video);
      assert.equal(f.sdk.makeAudioTrack().enabled,microphone);
      assert.ok(!f.commands.some(x=>x[0]==='deprecatedAttach'));
      f.sdk.lastCall.fire('Connected');
      assert.equal(f.commands.at(-1)[0],microphone?'unmute':'mute');
    }
  });
  await test('latest microphone choice is applied while asynchronous call setup is pending',async()=>{
    const f=fixture();await f.invoke('Client.setWebMediaIntent',{sendAudio:false});
    await f.invoke('Client.call',{number:'room',conference:true});const track=f.sdk.makeAudioTrack();
    await f.invoke('Call.sendAudioForCall',{callId:'test-call',enable:true});assert.equal(track.enabled,true);
    await f.invoke('Call.sendAudioForCall',{callId:'test-call',enable:false});assert.equal(track.enabled,false);
    f.sdk.lastCall.fire('Connected');assert.equal(f.commands.at(-1)[0],'mute');
  });
  await test('reconnected signaling does not claim media recovered before ICE completes',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});f.sdk.lastCall.fire('Connected');
    f.sdk.fire('Reconnecting');f.sdk.fire('Reconnecting');f.sdk.setTestState('LOGGED_IN');f.sdk.fire('Reconnected');
    let events=f.received.map(x=>x.data.event);
    assert.equal(events.filter(x=>x==='callReconnecting').length,1);
    assert.ok(!events.includes('callReconnected'));
    await f.invoke('Call.sendAudioForCall',{callId:'test-call',enable:false});
    f.sdk.lastCall.fire('ICECompleted');f.sdk.lastCall.fire('ICECompleted');
    events=f.received.map(x=>x.data.event);
    assert.equal(events.filter(x=>x==='callReconnected').length,1);
    assert.equal(f.commands.at(-1)[0],'mute');
  });
  await test('reconnected before login remains Connected and closed calls cannot revive',async()=>{
    const f=fixture();f.sdk.setTestState('CONNECTED');f.sdk.fire('Reconnected');
    assert.equal(f.received.at(-1).data.event,'connectionEstablished');
    await f.invoke('Client.call',{number:'room',conference:true});const old=f.sdk.lastCall;
    old.fire('Connected');f.sdk.fire('Reconnecting');old.hangup();old.fire('ICECompleted');old.fire('Connected');
    assert.ok(!f.received.some(x=>x.data.event==='callReconnected'));
  });
  await test('errors identify the failing stage without disclosing raw SDK details',async()=>{
    const f=fixture();f.sdk.callConference=()=>{throw new TypeError('secret token in URL');};
    await assert.rejects(f.invoke('Client.call',{conference:true}),e=>e.code==='ERROR_WEB_CALL_CREATE'&&!JSON.stringify(e).includes('secret'));
    f.sdk.callConference=()=>{const e=new Error('secret');e.name='NotAllowedError';throw e;};
    await assert.rejects(f.invoke('Client.call',{conference:true}),e=>e.code==='ERROR_WEB_MEDIA_PERMISSION');
  });
  await test('actual rejected auth codes preserve token fallback and safe failure details',async()=>{
    const f=fixture();f.sdk.loginWithOneTimeKey=async()=>{throw {code:401,token:'secret'};};
    await assert.rejects(f.invoke('Client.loginWithKey',{}),e=>e.code==='ERROR_INVALID_PASSWORD'&&e.message.includes('401')&&!JSON.stringify(e).includes('secret'));
    f.sdk.loginWithToken=async()=>{throw {code:701,token:'secret'};};
    await assert.rejects(f.invoke('Client.loginWithToken',{}),e=>e.code==='ERROR_TOKEN_EXPIRED');
  });
  await test('new calls keep their own microphone choice after old call cleanup',async()=>{
    const f=fixture();await f.invoke('Client.setWebMediaIntent',{sendAudio:false});await f.invoke('Client.call',{conference:true});
    const oldTrack=f.sdk.makeAudioTrack();f.sdk.lastCall.fire('Connected');await f.invoke('Call.hangupCall',{callId:'test-call'});
    await f.invoke('Client.setWebMediaIntent',{sendAudio:true});await f.invoke('Client.call',{conference:true});
    assert.equal(f.sdk.makeAudioTrack().enabled,true);assert.equal(oldTrack.enabled,false);
  });
  await test('endpoint subscription delivers stream before actual video dimensions are reported',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});
    const ep=new f.Endpoint(),media=new f.Renderer('remote-video','video',false);
    f.sdk.lastCall.fire('EndpointAdded',{endpoint:ep});ep.fire('RemoteMediaAdded',{mediaRenderer:media});
    const events=f.received.map(x=>x.data.event);
    assert.deepEqual(events.slice(0,3),['endpointAdded','remoteVideoStreamAdded','startReceivingVideoStream']);
    const renderer=await f.invoke('VideoStream.addVideoRenderer',{streamId:media.id});
    const element=f.bridge.rendererElement(renderer.textureId);
    assert.equal(element.muted,true); // SDK original is the single audio source.
    element.fire('loadeddata');
    assert.equal(f.received.at(-1).data.width,320);
    assert.equal(f.received.at(-1).data.height,240);
  });
  await test('video subscription controls call the SDK enable/disable and requested size',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});const ep=new f.Endpoint();
    f.sdk.lastCall.fire('EndpointAdded',{endpoint:ep});ep.fire('RemoteMediaAdded',{mediaRenderer:new f.Renderer('v','video',false)});
    await f.invoke('VideoStream.stopReceivingRemoteVideoStream',{streamId:'v'});
    await f.invoke('VideoStream.startReceivingRemoteVideoStream',{streamId:'v'});
    await f.invoke('VideoStream.requestVideoSizeRemoteVideoStream',{streamId:'v',width:180,height:320});
    assert.equal(f.commands.filter(x=>['enable','disable','videoSize'].includes(x[0])).length,3);
  });
  await test('missing receive is reported only after warmup and clears after real media unmute',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});const ep=new f.Endpoint();
    f.sdk.lastCall.fire('EndpointAdded',{endpoint:ep});const media=new f.Renderer('v','video',false);media.track.muted=true;
    ep.fire('RemoteMediaAdded',{mediaRenderer:media});
    assert.equal((await f.invoke('Call.getCurrentQualityIssues',{callId:'test-call'}))[7],0);
    f.elapse(11000);
    assert.equal((await f.invoke('Call.getCurrentQualityIssues',{callId:'test-call'}))[7],3);
    media.track.muted=false;
    assert.equal((await f.invoke('Call.getCurrentQualityIssues',{callId:'test-call'}))[7],0);
  });
  await test('deliberately stopped video is excluded from receive failure',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});const ep=new f.Endpoint();
    f.sdk.lastCall.fire('EndpointAdded',{endpoint:ep});const media=new f.Renderer('v','video',false);media.track.muted=true;
    ep.fire('RemoteMediaAdded',{mediaRenderer:media});f.elapse(11000);
    await f.invoke('VideoStream.stopReceivingRemoteVideoStream',{streamId:'v'});
    assert.equal((await f.invoke('Call.getCurrentQualityIssues',{callId:'test-call'}))[7],0);
  });
  await test('recording control uses the existing call messaging channel',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});
    await f.invoke('Call.sendMessageForCall',{callId:'test-call',message:'{"type":"record_start"}'});
    assert.equal(f.commands.at(-1)[0],'message');
    f.sdk.lastCall.fire('MessageReceived',{text:'{"type":"recording_started"}'});
    assert.equal(f.received.at(-1).data.message,'{"type":"recording_started"}');
  });
  await test('receiving video uses media renderers instead of deprecated showRemoteVideo',async()=>{
    const f=fixture();await f.invoke('Client.call',{conference:true});const ep=new f.Endpoint();
    f.sdk.lastCall.fire('EndpointAdded',{endpoint:ep});ep.fire('RemoteMediaAdded',{mediaRenderer:new f.Renderer('v','video',false)});
    await f.invoke('Call.receiveVideoForCall',{callId:'test-call'});
    assert.equal(f.commands.at(-1)[0],'enable');
    ep.fire('MediaRenderDisabled',{mediaRenderer:{id:'v',kind:'video'},reason:'automatic'});
    assert.equal(f.received.at(-1).data.reason,0);
  });
  await test('hangup pauses media, detaches microphone and cleans renderer elements',async()=>{
    const f=fixture();await f.invoke('Client.call',{number:'room',conference:true});const ep=new f.Endpoint();
    f.sdk.lastCall.fire('EndpointAdded',{endpoint:ep});const media=new f.Renderer('v','video',false);ep.fire('RemoteMediaAdded',{mediaRenderer:media});
    const renderer=await f.invoke('VideoStream.addVideoRenderer',{streamId:'v'});const el=f.bridge.rendererElement(renderer.textureId);
    await f.invoke('Call.hangupCall',{callId:'test-call'});
    assert.equal(el.srcObject,null);assert.equal(media.element.paused,true);
    assert.ok(f.commands.some(x=>x[0]==='detachMic'));
  });
  console.log(count+' web adapter behavior checks passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
