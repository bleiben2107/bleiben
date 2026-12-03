import 'dart:ui_web' as ui_web;

import 'package:flutter/widgets.dart';
import 'package:web/web.dart' as web;

final _registered = <String>{};

Widget embedFrame({required String url, required String title, required Widget fallback}) {
  final viewType = 'embed-frame-${url.hashCode}';
  if (_registered.add(viewType)) {
    ui_web.platformViewRegistry.registerViewFactory(viewType, (int _) {
      return web.HTMLIFrameElement()
        ..src = url
        ..style.border = '0'
        ..style.width = '100%'
        ..style.height = '100%'
        ..title = title
        ..referrerPolicy = 'strict-origin-when-cross-origin';
    });
  }
  return HtmlElementView(key: ValueKey(viewType), viewType: viewType);
}
