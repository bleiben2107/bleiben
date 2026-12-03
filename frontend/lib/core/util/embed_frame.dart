import 'package:flutter/widgets.dart';

import 'embed_frame_stub.dart' if (dart.library.js_interop) 'embed_frame_web.dart' as impl;

/// Shows [url] in an embedded frame (web). Other platforms get [fallback].
Widget embedFrame({required String url, required String title, required Widget fallback}) =>
    impl.embedFrame(url: url, title: title, fallback: fallback);
