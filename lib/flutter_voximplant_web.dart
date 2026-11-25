import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';
import 'dart:ui_web' as ui_web;

import 'package:flutter/services.dart';
import 'package:flutter_web_plugins/flutter_web_plugins.dart';
import 'package:web/web.dart' as web;

@JS('KlsVoxWeb.invoke')
external JSPromise<JSString> _invoke(JSString method, JSString arguments);
@JS('KlsVoxWeb.listen')
external void _listen(JSFunction callback);
@JS('KlsVoxWeb.rendererElement')
external web.HTMLElement _rendererElement(JSNumber id);
@JS('KlsVoxWeb.subscribed')
external void _subscribed(JSString name);

/// Browser implementation of the same channels used by the native plugin.
/// The SDK and adapter are bundled assets, not mutable third-party scripts.
class VoximplantWeb {
  VoximplantWeb(this.registrar);
  final Registrar registrar;
  final _controllers = <String, StreamController<Object?>>{};
  final _pending = <String, List<Object?>>{};
  final _rendererTypes = <int>{};
  Future<void>? _loading;

  static void registerWith(Registrar registrar) {
    final plugin = VoximplantWeb(registrar);
    for (final name in ['connection_events', 'incoming_calls', 'audio_device_events', 'logs']) {
      plugin._channel('plugins.voximplant.com/$name');
    }
    MethodChannel('plugins.voximplant.com/client', const StandardMethodCodec(),
            registrar.messenger)
        .setMethodCallHandler(plugin.handleMethodCall);
  }

  void _channel(String name) {
    if (_controllers.containsKey(name)) return;
    late StreamController<Object?> controller;
    controller = StreamController<Object?>.broadcast(sync: true,
      onListen: () {
        scheduleMicrotask(() {
          for (final event in _pending.remove(name) ?? <Object?>[]) {
            controller.add(event);
          }
        });
        if (_loading != null) _loading!.then((_) => _subscribed(name.toJS));
      },
    );
    _controllers[name] = controller;
    PluginEventChannel(name, const StandardMethodCodec(), registrar.messenger)
        .setController(controller);
  }

  void _event(JSString encoded) {
    final event = jsonDecode(encoded.toDart) as Map<String, dynamic>;
    final name = event['channel'] as String;
    _channel(name);
    final controller = _controllers[name]!;
    if (controller.hasListener) {
      controller.add(event['data']);
    } else {
      final pending = _pending.putIfAbsent(name, () => []);
      if (pending.length < 100) pending.add(event['data']);
    }
  }

  Future<void> _loadScript(String name) async {
    final script = web.HTMLScriptElement()
      ..src = Uri.parse(web.document.baseURI).resolve('assets/packages/flutter_voximplant/assets/web/$name').toString()
      ..async = false;
    final complete = Completer<void>();
    script.addEventListener('load', ((web.Event _) {
      if (!complete.isCompleted) complete.complete();
    }).toJS);
    script.addEventListener('error', ((web.Event _) {
      if (!complete.isCompleted) complete.completeError(PlatformException(
          code: 'ERROR_WEB_SDK_LOAD', message: 'Не удалось загрузить модуль эфира'));
    }).toJS);
    web.document.head!.append(script);
    await complete.future.timeout(const Duration(seconds: 20));
  }

  Future<void> _load() async {
    await _loadScript('voximplant.min.js');
    await _loadScript('kls_voximplant_bridge.js');
    _listen(_event.toJS);
  }

  Future<Object?> handleMethodCall(MethodCall call) async {
    await (_loading ??= _load());
    try {
      final encoded = await _invoke(call.method.toJS, jsonEncode(call.arguments).toJS).toDart;
      final envelope = jsonDecode(encoded.toDart) as Map<String, dynamic>;
      final error = envelope['error'];
      if (error is Map) {
        throw PlatformException(code: error['code'].toString(),
            message: error['message']?.toString());
      }
      final result = envelope['result'];
      if (call.method == 'Call.getCurrentQualityIssues' && result is Map) {
        return <int, int>{for (final entry in result.entries)
          int.parse(entry.key.toString()): (entry.value as num).toInt()};
      }
      if (call.method == 'Client.call' && result is Map) {
        final id = result['callId'];
        _channel('plugins.voximplant.com/call_$id');
        _channel('plugins.voximplant.com/quality_issues_call_$id');
      }
      if (call.method == 'VideoStream.addVideoRenderer' && result is Map) {
        final id = result['textureId'] as int;
        _channel('plugins.voximplant.com/renderer_$id');
        if (_rendererTypes.add(id)) {
          ui_web.platformViewRegistry.registerViewFactory(
              'voximplant-renderer-$id', (_) => _rendererElement(id.toJS));
        }
      }
      return result;
    } on PlatformException { rethrow; }
    catch (_) {
      // SDK errors can contain credentials; expose only a bounded generic error.
      throw PlatformException(code: 'ERROR_WEB_SDK', message: 'Ошибка браузерного модуля эфира');
    }
  }
}
