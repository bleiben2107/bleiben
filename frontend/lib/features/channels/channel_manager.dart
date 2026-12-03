import 'package:flutter/material.dart';

import '../../core/config/api_config.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_fonts.dart';
import '../../core/theme/app_theme.dart';
import '../../core/util/download.dart';
import '../../core/util/embed_frame.dart';
import '../../core/widgets/page_layout.dart';
import '../auth/auth_models.dart';
import '../bookings/booking_dialogs.dart';
import '../bookings/bookings_api.dart';
import 'channels_screen.dart';

const _base = '/api/channels/channex';

enum CmTab { overview, channels, mapping, rooms, inventory, rules, content, bookings, messages, reviews, analytics, sync, alerts, ical }

class _TabDef {
  const _TabDef(this.tab, this.label, this.icon);
  final CmTab tab;
  final String label;
  final IconData icon;
}

/// Every section of the channel manager, in one module (docs/channex/architecture.md §4).
const _groups = <(String, List<_TabDef>)>[
  ('Channels', [
    _TabDef(CmTab.overview, 'Overview', Icons.space_dashboard_outlined),
    _TabDef(CmTab.channels, 'Channels', Icons.hub_outlined),
    _TabDef(CmTab.mapping, 'Mapping', Icons.account_tree_outlined),
  ]),
  ('Distribution', [
    _TabDef(CmTab.rooms, 'Rooms & rates', Icons.bed_outlined),
    _TabDef(CmTab.inventory, 'Inventory', Icons.calendar_view_month_outlined),
    _TabDef(CmTab.rules, 'Rules', Icons.tune),
    _TabDef(CmTab.content, 'Content', Icons.photo_library_outlined),
  ]),
  ('Guests', [
    _TabDef(CmTab.bookings, 'Bookings', Icons.luggage_outlined),
    _TabDef(CmTab.messages, 'Messages', Icons.forum_outlined),
    _TabDef(CmTab.reviews, 'Reviews', Icons.reviews_outlined),
  ]),
  ('Health', [
    _TabDef(CmTab.analytics, 'Analytics', Icons.insights_outlined),
    _TabDef(CmTab.sync, 'Sync log', Icons.sync_alt),
    _TabDef(CmTab.alerts, 'Alerts', Icons.notifications_active_outlined),
    _TabDef(CmTab.ical, 'iCal links', Icons.link),
  ]),
];

String _ago(String? iso) {
  if (iso == null || iso.isEmpty) return 'never';
  final t = DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final d = DateTime.now().difference(t);
  if (d.inMinutes < 1) return 'just now';
  if (d.inMinutes < 60) return '${d.inMinutes} min ago';
  if (d.inHours < 24) return '${d.inHours} h ago';
  return prettyDate(ymd(t));
}

enum _Tone { ok, warn, bad, idle }

Widget _pill(_Tone tone, String text) {
  final (bg, fg) = switch (tone) {
    _Tone.ok => (AppTheme.successSoft, AppTheme.success),
    _Tone.warn => (AppTheme.warningSoft, AppTheme.warningInk),
    _Tone.bad => (AppTheme.dangerSoft, AppTheme.danger),
    _Tone.idle => (const Color(0xFFEDF0E5), AppTheme.muted),
  };
  return Container(
    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 2),
    decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(999)),
    child: Text(text, style: AppFonts.sans(fontSize: 12, fontWeight: FontWeight.w600, color: fg)),
  );
}

Widget _banner(String text, {IconData icon = Icons.info_outline, String? title}) => Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: AppTheme.warningSoft, borderRadius: BorderRadius.circular(12)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, color: AppTheme.warningInk, size: 20),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (title != null) Text(title, style: AppFonts.sans(fontWeight: FontWeight.w600)),
            Text(text, style: AppFonts.sans(fontSize: 13.5, color: title == null ? AppTheme.ink : AppTheme.muted)),
          ]),
        ),
      ]),
    );

Widget _notConfigured() => _banner(
      'Airbnb, Booking.com and other channels appear here once your channel connection is set up. iCal links keep working meanwhile.',
      icon: Icons.cloud_off_outlined,
      title: 'OTA connections aren\'t switched on for this workspace yet',
    );

Widget _empty(IconData icon, String title, String subtitle, {Widget? action}) => Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 40, color: AppTheme.forest),
            const SizedBox(height: 8),
            Text(title, textAlign: TextAlign.center, style: AppFonts.sans(fontSize: 18, fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            Text(subtitle, textAlign: TextAlign.center, style: AppFonts.sans(color: AppTheme.muted)),
            if (action != null) ...[const SizedBox(height: 14), action],
          ]),
        ),
      ),
    );

BoxDecoration _cardBox({bool dashed = false}) => BoxDecoration(
      color: dashed ? AppTheme.paper : Colors.white,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: const Color(0xFFDFE3D8)),
      boxShadow: dashed ? null : const [BoxShadow(color: Color(0x0D203C31), blurRadius: 2, offset: Offset(0, 1))],
    );

/// Channel Manager — the single home for every OTA connection and sync section.
class ChannelsScreen extends StatefulWidget {
  const ChannelsScreen({super.key, required this.api, required this.bookings, required this.membership});

  final ApiClient api;
  final BookingsApi bookings;
  final Membership membership;

  @override
  State<ChannelsScreen> createState() => _ChannelsScreenState();
}

class _ChannelsScreenState extends State<ChannelsScreen> {
  CmTab _tab = CmTab.overview;
  List<Map>? _properties;
  int _propertyId = 0;

  bool get _canWrite => widget.membership.can('channels.write');

  @override
  void initState() {
    super.initState();
    _loadProperties();
  }

  Future<void> _loadProperties() async {
    try {
      final list = ((await widget.api.get('$_base/properties')) as List).cast<Map>();
      if (!mounted) return;
      setState(() {
        _properties = list;
        if (!list.any((p) => p['id'] == _propertyId)) {
          final first = list.firstWhere((p) => p['status'] == 'activated', orElse: () => list.isEmpty ? const {} : list.first);
          _propertyId = (first['id'] as num?)?.toInt() ?? 0;
        }
      });
    } catch (_) {
      if (mounted) setState(() => _properties = const []);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= 980;
    final props = _properties;
    final property = props?.cast<Map?>().firstWhere((p) => p?['id'] == _propertyId, orElse: () => null);
    final needsProperty = !{CmTab.overview, CmTab.sync, CmTab.ical, CmTab.analytics, CmTab.alerts}.contains(_tab);

    Widget body;
    if (_tab == CmTab.ical) {
      body = IcalChannels(api: widget.api, bookings: widget.bookings, membership: widget.membership, embedded: true);
    } else if (props == null) {
      body = const Center(child: CircularProgressIndicator());
    } else if (needsProperty && property == null) {
      body = _empty(Icons.holiday_village_outlined, 'No properties yet', 'Create and publish a property, then connect it to your channels here.');
    } else {
      final key = ValueKey('${_tab.name}-$_propertyId');
      body = switch (_tab) {
        CmTab.overview => _Overview(key: key, api: widget.api, onOpen: (t) => setState(() => _tab = t)),
        CmTab.channels => _Channels(key: key, api: widget.api, property: property!, canWrite: _canWrite, onChanged: _loadProperties),
        CmTab.mapping => _Mapping(key: key, api: widget.api, property: property!, canWrite: _canWrite, onConnect: () => setState(() => _tab = CmTab.channels)),
        CmTab.rooms => _RoomsRates(key: key, api: widget.api, property: property!, canWrite: _canWrite, onConnect: () => setState(() => _tab = CmTab.channels)),
        CmTab.inventory => _Inventory(key: key, api: widget.api, property: property!, canWrite: _canWrite),
        CmTab.rules => _Rules(key: key, api: widget.api, property: property!, canWrite: _canWrite, onConnect: () => setState(() => _tab = CmTab.channels)),
        CmTab.content => _Content(key: key, api: widget.api, property: property!, canWrite: _canWrite, onConnect: () => setState(() => _tab = CmTab.channels)),
        CmTab.bookings => _ChannelBookings(key: key, api: widget.api, property: property!, canWrite: _canWrite),
        CmTab.messages => _Messages(key: key, api: widget.api, property: property!, canWrite: _canWrite),
        CmTab.alerts => _Alerts(key: key, api: widget.api, canWrite: _canWrite),
        CmTab.analytics => _Analytics(key: key, api: widget.api, properties: props),
        CmTab.reviews => _Reviews(key: key, api: widget.api, property: property!, canWrite: _canWrite),
        _ => _SyncLog(key: key, api: widget.api, canWrite: _canWrite),
      };
    }

    final picker = needsProperty && (props?.isNotEmpty ?? false)
        ? SizedBox(
            width: wide ? 260 : double.infinity,
            child: DropdownButtonFormField<int>(
              initialValue: _propertyId == 0 ? null : _propertyId,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Property', isDense: true),
              items: [
                for (final p in props!)
                  DropdownMenuItem(value: (p['id'] as num).toInt(), child: Text('${p['title']}${p['status'] == 'activated' ? '' : ' (draft)'}', overflow: TextOverflow.ellipsis)),
              ],
              onChanged: (v) => setState(() => _propertyId = v ?? _propertyId),
            ),
          )
        : null;

    return Padding(
      padding: EdgeInsets.fromLTRB(wide ? 32 : 12, 18, wide ? 32 : 12, 0),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        PageHeader(
          bottomGap: 12,
          child: Wrap(spacing: 12, runSpacing: 10, crossAxisAlignment: WrapCrossAlignment.end, children: [
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: wide ? 640 : double.infinity),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text('Channel Manager', style: AppFonts.sans(fontSize: 30, fontWeight: FontWeight.w600)),
                Text('Connect Airbnb, Booking.com and more. Prices, availability and bookings stay in sync automatically.', style: AppFonts.sans(color: AppTheme.muted)),
              ]),
            ),
            if (picker != null) picker,
          ]),
        ),
        _tabBar(),
        const SizedBox(height: 18),
        Expanded(child: body),
      ]),
    );
  }

  /// One tab bar for every screen size; groups are separated by a thin divider.
  Widget _tabBar() => Container(
        height: 46,
        decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Color(0xFFDFE3D8)))),
        child: ListView(scrollDirection: Axis.horizontal, children: [
          for (var gi = 0; gi < _groups.length; gi++) ...[
            if (gi > 0) const Padding(padding: EdgeInsets.symmetric(horizontal: 6, vertical: 13), child: VerticalDivider(width: 1, thickness: 1, color: Color(0xFFDFE3D8))),
            for (final t in _groups[gi].$2) _TabItem(def: t, active: t.tab == _tab, onTap: () => setState(() => _tab = t.tab)),
          ],
        ]),
      );
}

class _TabItem extends StatelessWidget {
  const _TabItem({required this.def, required this.active, required this.onTap});
  final _TabDef def;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final color = active ? AppTheme.forest : AppTheme.muted;
    return InkWell(
      key: Key('cm-tab-${def.tab.name}'),
      onTap: onTap,
      hoverColor: Colors.transparent,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(border: Border(bottom: BorderSide(color: active ? AppTheme.terra : Colors.transparent, width: 2))),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(def.icon, size: 18, color: color),
          const SizedBox(width: 7),
          Text(def.label, style: AppFonts.sans(fontSize: 14, fontWeight: active ? FontWeight.w600 : FontWeight.w500, color: active ? AppTheme.forest : AppTheme.muted)),
        ]),
      ),
    );
  }
}

/// Loads one JSON endpoint and rebuilds; shared by every tab.
mixin _Loader<T extends StatefulWidget> on State<T> {
  Map<String, dynamic>? data;
  String? error;
  Future<dynamic> fetch();

  Future<void> load() async {
    try {
      final r = await fetch();
      if (mounted) setState(() => (data = (r as Map).cast<String, dynamic>(), error = null));
    } catch (e) {
      if (mounted) setState(() => error = errorText(e));
    }
  }

  @override
  void initState() {
    super.initState();
    load();
  }

  Widget? loadingOrError() {
    if (error != null) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(error!, style: AppFonts.sans(color: AppTheme.danger)),
          const SizedBox(height: 10),
          OutlinedButton(onPressed: load, child: const Text('Try again')),
        ]),
      );
    }
    if (data == null) return const Center(child: CircularProgressIndicator());
    return null;
  }
}

// ── Alerts ──────────────────────────────────────────────────────────────────
String _hourLabel(int h) => '${h == 0 ? 12 : h > 12 ? h - 12 : h}:00 ${h < 12 ? 'am' : 'pm'}';

class _Alerts extends StatefulWidget {
  const _Alerts({super.key, required this.api, required this.canWrite});
  final ApiClient api;
  final bool canWrite;

  @override
  State<_Alerts> createState() => _AlertsState();
}

class _AlertsState extends State<_Alerts> with _Loader {
  bool _saving = false;

  @override
  Future fetch() => widget.api.get('$_base/alert-settings');

  Future<void> _save(Map<String, dynamic> body) async {
    setState(() => _saving = true);
    try {
      await widget.api.patch('$_base/alert-settings', body);
      await load();
      if (mounted) showSnack(context, 'Saved');
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _preview() async {
    try {
      final d = (await widget.api.get('$_base/digest-preview')) as Map;
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('${d['title']}'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              SelectableText('${d['body']}', key: const Key('cm-digest-preview'), style: AppFonts.sans(height: 1.6)),
              if (d['quiet'] == true) ...[
                const SizedBox(height: 10),
                Text('Nothing happened, so with "Skip quiet days" on this one wouldn\'t be sent.', style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
              ],
            ]),
          ),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Close'))],
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    final kinds = (d['kinds'] as List).cast<Map>();
    final digestOn = kinds.firstWhere((k) => k['key'] == 'channel_digest', orElse: () => const {})['on'] != false;
    final off = !widget.canWrite || _saving;
    Widget tile(String title, bool value, ValueChanged<bool>? onChanged, {String? subtitle}) => SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(title, style: AppFonts.sans(fontSize: 14.5)),
          subtitle: subtitle == null ? null : Text(subtitle, style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
          value: value,
          onChanged: off ? null : onChanged,
        );
    Widget card(String title, List<Widget> children) => Container(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
          decoration: _cardBox(),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(title, style: AppFonts.sans(fontWeight: FontWeight.w600)),
            const SizedBox(height: 6),
            ...children,
          ]),
        );
    final alerts = card('Tell me when', [
      Text('Alerts appear in Notifications and are emailed to owners and managers.', style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
      for (final k in kinds.where((k) => k['key'] != 'channel_digest'))
        tile('${k['label']}', k['on'] != false, (v) => _save({'kinds': {k['key']: v}})),
      const Divider(),
      tile('Email these alerts', d['owner_email'] != false, (v) => _save({'owner_email': v}), subtitle: 'Off: they still appear in Notifications.'),
    ]);
    final digest = card('Daily summary', [
      tile('Send a daily channel summary', digestOn, (v) => _save({'kinds': {'channel_digest': v}}),
          subtitle: "New, changed and cancelled channel bookings, today's arrivals, and anything that needs attention."),
      const SizedBox(height: 8),
      SizedBox(
        width: 220,
        child: DropdownButtonFormField<int>(
          key: const Key('cm-digest-hour'),
          initialValue: (d['digest_hour'] as num).toInt(),
          decoration: const InputDecoration(labelText: 'Send at (India time)'),
          items: [for (var h = 0; h < 24; h++) DropdownMenuItem(value: h, child: Text(_hourLabel(h)))],
          onChanged: off || !digestOn ? null : (v) => _save({'digest_hour': v}),
        ),
      ),
      const SizedBox(height: 4),
      tile('Skip quiet days', d['digest_skip_quiet'] != false, digestOn ? (v) => _save({'digest_skip_quiet': v}) : null, subtitle: "Don't send it when nothing happened."),
      const SizedBox(height: 8),
      Align(
        alignment: Alignment.centerLeft,
        child: SizedBox(
          width: 240,
          child: OutlinedButton.icon(key: const Key('cm-digest-preview-btn'), onPressed: _preview, icon: const Icon(Icons.visibility_outlined, size: 18), label: const Text("Preview today's summary")),
        ),
      ),
    ]);
    return ListView(key: const Key('cm-alerts'), padding: const EdgeInsets.only(top: 8, bottom: 24), children: [
      LayoutBuilder(builder: (context, c) {
        return c.maxWidth >= 760
            ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(child: alerts), const SizedBox(width: 12), Expanded(child: digest)])
            : Column(children: [alerts, const SizedBox(height: 12), digest]);
      }),
    ]);
  }
}

// ── Analytics ───────────────────────────────────────────────────────────────
const _ranges = [
  ('30', 'Last 30 days'),
  ('90', 'Last 90 days'),
  ('365', 'Last 12 months'),
  ('next90', 'Next 90 days (on the books)'),
];
const _chColors = [Color(0xFF2F5D50), Color(0xFFC8794A), Color(0xFF4A7FC8), Color(0xFF9A6BC0), Color(0xFFC0A03A), Color(0xFF5AA58A), Color(0xFFB55A6A), Color(0xFF777777)];
const _monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
String _pct(dynamic n) => '${(((n as num?) ?? 0) * 100).round()}%';

class _Analytics extends StatefulWidget {
  const _Analytics({super.key, required this.api, required this.properties});
  final ApiClient api;
  final List properties;

  @override
  State<_Analytics> createState() => _AnalyticsState();
}

class _AnalyticsState extends State<_Analytics> with _Loader {
  String _range = '90';
  int _pid = 0;

  (String, String) _dates() {
    final now = DateTime.now();
    return switch (_range) {
      'next90' => (ymd(now), ymd(now.add(const Duration(days: 90)))),
      _ => (ymd(now.subtract(Duration(days: int.parse(_range) - 1))), ymd(now.add(const Duration(days: 1)))),
    };
  }

  @override
  Future fetch() {
    final (from, to) = _dates();
    return widget.api.get('$_base/analytics?from=$from&to=$to${_pid != 0 ? '&property_id=$_pid' : ''}');
  }

  void _set(VoidCallback f) {
    setState(() {
      f();
      data = null;
      error = null;
    });
    load();
  }

  void _export(Map d) {
    String cell(dynamic v) => '"${'${v ?? ''}'.replaceAll('"', '""')}"';
    final rows = <List>[
      ['Channel', 'Bookings', 'Cancelled', 'Cancellation rate', 'Nights', 'Revenue', 'Commission', 'After commission', 'Avg nightly rate', 'Avg days booked ahead', 'Avg stay (nights)', 'Revenue share'],
      for (final c in (d['channels'] as List).cast<Map>())
        [c['channel'], c['bookings'], c['cancelled'], c['cancellation_rate'], c['nights'], c['revenue'], c['commission'], c['net'], c['adr'], c['avg_lead_days'], c['avg_stay_nights'], c['revenue_share']],
    ];
    final t = d['totals'] as Map;
    rows.add(['Total', t['bookings'], t['cancelled'], t['cancellation_rate'], t['nights'], t['revenue'], t['commission'], t['net'], t['adr'], '', '', 1]);
    final ok = downloadText('bleiben-channel-analytics-${d['from']}-to-${d['to']}.csv', rows.map((r) => r.map(cell).join(',')).join('\r\n'));
    if (!ok && mounted) showSnack(context, 'Export works in the web app');
  }

  @override
  Widget build(BuildContext context) {
    final filters = Wrap(spacing: 12, runSpacing: 12, crossAxisAlignment: WrapCrossAlignment.end, children: [
      SizedBox(
        width: 240,
        child: DropdownButtonFormField<String>(
          key: const Key('cm-analytics-range'),
          initialValue: _range,
          decoration: const InputDecoration(labelText: 'Period'),
          items: [for (final r in _ranges) DropdownMenuItem(value: r.$1, child: Text(r.$2))],
          onChanged: (v) => _set(() => _range = v ?? '90'),
        ),
      ),
      SizedBox(
        width: 260,
        child: DropdownButtonFormField<int>(
          initialValue: _pid,
          decoration: const InputDecoration(labelText: 'Property'),
          items: [
            const DropdownMenuItem(value: 0, child: Text('All properties')),
            for (final p in widget.properties.cast<Map>()) DropdownMenuItem(value: (p['id'] as num).toInt(), child: Text('${p['title']}', overflow: TextOverflow.ellipsis)),
          ],
          onChanged: (v) => _set(() => _pid = v ?? 0),
        ),
      ),
      if (data != null && (data!['channels'] as List).isNotEmpty)
        SizedBox(
          width: 150,
          child: OutlinedButton.icon(onPressed: () => _export(data!), icon: const Icon(Icons.download, size: 18), label: const Text('Export CSV')),
        ),
    ]);
    final wait = loadingOrError();
    if (wait != null) return ListView(padding: const EdgeInsets.only(top: 8), children: [filters, const SizedBox(height: 40), SizedBox(height: 200, child: wait)]);
    final d = data!;
    final t = (d['totals'] as Map).cast<String, dynamic>();
    final channels = (d['channels'] as List).cast<Map>();
    final months = (d['months'] as List).cast<Map>();
    Color color(String name) {
      final i = channels.indexWhere((c) => c['channel'] == name);
      return _chColors[(i < 0 ? 0 : i) % _chColors.length];
    }

    final maxMonth = months.fold<num>(1, (m, x) => (x['revenue'] as num) > m ? x['revenue'] as num : m);
    TextStyle head = AppFonts.sans(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted);
    return ListView(key: const Key('cm-analytics'), padding: const EdgeInsets.only(top: 8, bottom: 24), children: [
      filters,
      const SizedBox(height: 16),
      LayoutBuilder(builder: (context, c) {
        final cols = c.maxWidth >= 1000 ? 5 : (c.maxWidth >= 420 ? 2 : 1);
        final w = (c.maxWidth - (cols - 1) * 12) / cols;
        return Wrap(spacing: 12, runSpacing: 12, children: [
          _Stat(width: w, label: 'Revenue', value: money((t['revenue'] as num?) ?? 0), icon: Icons.payments_outlined),
          _Stat(width: w, label: 'After commission', value: money((t['net'] as num?) ?? 0), icon: Icons.account_balance_wallet_outlined),
          _Stat(width: w, label: 'Occupancy', value: _pct(t['occupancy']), icon: Icons.hotel_outlined),
          _Stat(width: w, label: 'Average nightly rate', value: money((t['adr'] as num?) ?? 0), icon: Icons.sell_outlined),
          _Stat(width: w, label: 'Cancellations', value: '${t['cancelled']} of ${t['bookings']}', icon: Icons.event_busy_outlined, tone: ((t['cancellation_rate'] as num?) ?? 0) > 0.2 ? _Tone.warn : null),
        ]);
      }),
      const SizedBox(height: 16),
      if (channels.isEmpty)
        _empty(Icons.insights_outlined, 'No stays in this period', 'Bookings from your channels and direct bookings show here once guests stay.')
      else ...[
        Container(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
          decoration: _cardBox(),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('By channel', style: AppFonts.sans(fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: DataTable(
                key: const Key('cm-analytics-table'),
                headingRowHeight: 36,
                columnSpacing: 22,
                columns: [
                  for (final h in ['Channel', 'Bookings', 'Cancelled', 'Nights', 'Revenue', 'Commission', 'After commission', 'Avg nightly', 'Booked ahead', 'Avg stay', 'Share'])
                    DataColumn(label: Text(h, style: head), numeric: const {'Revenue', 'Commission', 'After commission', 'Avg nightly'}.contains(h)),
                ],
                rows: [
                  for (final c in channels)
                    DataRow(cells: [
                      DataCell(Row(mainAxisSize: MainAxisSize.min, children: [
                        Container(width: 10, height: 10, decoration: BoxDecoration(color: color('${c['channel']}'), borderRadius: BorderRadius.circular(3))),
                        const SizedBox(width: 8),
                        Text('${c['channel']}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                      ])),
                      DataCell(Text('${c['bookings']}')),
                      DataCell(Text((c['cancelled'] as num) > 0 ? '${c['cancelled']} (${_pct(c['cancellation_rate'])})' : '0')),
                      DataCell(Text('${c['nights']}')),
                      DataCell(Text(money(c['revenue'] as num))),
                      DataCell(Text((c['commission'] as num) > 0 ? money(c['commission'] as num) : '—')),
                      DataCell(Text(money(c['net'] as num), style: AppFonts.sans(fontWeight: FontWeight.w600))),
                      DataCell(Text(money(c['adr'] as num))),
                      DataCell(Text('${(c['avg_lead_days'] as num).round()} days')),
                      DataCell(Text('${(c['avg_stay_nights'] as num).toStringAsFixed(1)} nights')),
                      DataCell(Text(_pct(c['revenue_share']))),
                    ]),
                ],
              ),
            ),
            const SizedBox(height: 8),
            Text('Revenue and nights count stays inside the period. Commission is what the channel reports; direct bookings have none.',
                style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
          ]),
        ),
        if (months.length > 1) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
            decoration: _cardBox(),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Revenue by month', style: AppFonts.sans(fontWeight: FontWeight.w600)),
              const SizedBox(height: 12),
              SizedBox(
                height: 170,
                child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  for (final m in months)
                    Expanded(
                      child: Tooltip(
                        message: '${m['month']}: ${money(m['revenue'] as num)}',
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 5),
                          child: Column(children: [
                            Expanded(
                              child: LayoutBuilder(builder: (context, c) {
                                final byCh = (m['by_channel'] as Map).cast<String, num>();
                                return Column(mainAxisAlignment: MainAxisAlignment.end, children: [
                                  for (final e in byCh.entries.toList().reversed)
                                    Container(height: c.maxHeight * e.value / maxMonth, decoration: BoxDecoration(color: color(e.key), borderRadius: BorderRadius.circular(2))),
                                ]);
                              }),
                            ),
                            const SizedBox(height: 4),
                            Text(_monthNames[int.parse('${m['month']}'.substring(5, 7)) - 1], style: AppFonts.sans(fontSize: 11.5, color: AppTheme.muted)),
                          ]),
                        ),
                      ),
                    ),
                ]),
              ),
            ]),
          ),
        ],
      ],
    ]);
  }
}

// ── Overview ────────────────────────────────────────────────────────────────
class _Overview extends StatefulWidget {
  const _Overview({super.key, required this.api, required this.onOpen});
  final ApiClient api;
  final void Function(CmTab) onOpen;

  @override
  State<_Overview> createState() => _OverviewState();
}

class _OverviewState extends State<_Overview> with _Loader {
  @override
  Future fetch() => widget.api.get('$_base/overview');

  Future<void> _resolve(Map a) async {
    try {
      await widget.api.post('$_base/alerts/${a['id']}/resolve', {});
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    final sync = (d['sync'] as Map).cast<String, dynamic>();
    final alerts = ((d['alerts'] as List?) ?? const []).cast<Map>();
    final byChannel = ((d['bookings_30d'] as List?) ?? const []).cast<Map>();
    final failed = (sync['failed'] as num?) ?? 0;
    final pending = (sync['pending'] as num?) ?? 0;
    final syncTone = failed > 0 ? _Tone.bad : (pending > 0 ? _Tone.warn : _Tone.ok);
    final cu = d['channel_units'] as Map?;

    Widget card(String title, Widget child) => Container(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
          decoration: _cardBox(),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(title, style: AppFonts.sans(fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            child,
          ]),
        );
    Widget health(String label, String value, [_Tone? tone]) => Container(
          padding: const EdgeInsets.symmetric(vertical: 9),
          decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Color(0xFFDFE3D8)))),
          child: Row(children: [
            Expanded(child: Text(label, style: AppFonts.sans(color: AppTheme.muted))),
            Text(value,
                style: AppFonts.sans(
                    fontWeight: FontWeight.w600, color: tone == _Tone.bad ? AppTheme.danger : (tone == _Tone.warn ? AppTheme.warningInk : AppTheme.ink))),
          ]),
        );

    return RefreshIndicator(
      onRefresh: load,
      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        if (d['configured'] != true) ...[_notConfigured(), const SizedBox(height: 16)],
        if (cu?['over'] == true) ...[
          _banner("You have ${cu!['used']} units on channels and your plan covers ${cu['limit']}. Everything keeps syncing, but you can't connect more until you add channel units in Subscription & Billing.",
              icon: Icons.warning_amber_rounded),
          const SizedBox(height: 16),
        ],
        LayoutBuilder(builder: (context, c) {
          final cols = c.maxWidth >= 860 ? 4 : (c.maxWidth >= 420 ? 2 : 1);
          final w = (c.maxWidth - (cols - 1) * 12) / cols;
          return Wrap(spacing: 12, runSpacing: 12, children: [
            _Stat(width: w, label: 'Properties on channels', value: '${d['properties']['connected']} / ${d['properties']['total']}', icon: Icons.holiday_village_outlined, onTap: () => widget.onOpen(CmTab.channels)),
            _Stat(width: w, label: 'Channel bookings · 30 days', value: '${d['totals_30d']['bookings']}', icon: Icons.luggage_outlined),
            _Stat(width: w, label: 'Channel revenue · 30 days', value: money((d['totals_30d']['revenue'] as num?) ?? 0), icon: Icons.payments_outlined),
            _Stat(
              width: w,
              label: 'Sync',
              value: failed > 0 ? '$failed failed' : (pending > 0 ? '$pending sending' : 'Up to date'),
              icon: Icons.sync,
              tone: syncTone,
              onTap: () => widget.onOpen(CmTab.sync),
            ),
          ]);
        }),
        const SizedBox(height: 16),
        LayoutBuilder(builder: (context, c) {
          final two = c.maxWidth >= 700;
          final channelsCard = card(
            'Bookings by channel · last 30 days',
            byChannel.isEmpty
                ? Padding(padding: const EdgeInsets.symmetric(vertical: 12), child: Text('No channel bookings yet.', style: AppFonts.sans(color: AppTheme.muted)))
                : Column(children: [
                    for (final r in byChannel)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        child: Row(children: [
                          Expanded(child: Text('${r['channel']}', style: AppFonts.sans(fontWeight: FontWeight.w600))),
                          Text('${r['bookings']} bookings', style: AppFonts.sans(color: AppTheme.muted)),
                          const SizedBox(width: 16),
                          Text(money((r['revenue'] as num?) ?? 0), style: AppFonts.sans(fontWeight: FontWeight.w600)),
                        ]),
                      ),
                  ]),
          );
          final healthCard = card('Sync health', Column(children: [
            health('Last update sent', _ago(sync['last_sent_at'] as String?)),
            health('Bookings checked', _ago(sync['feed_polled_at'] as String?), sync['feed_ok'] == false ? _Tone.bad : null),
            health('Bookings waiting to import', '${sync['bookings_waiting'] ?? 0}', ((sync['bookings_waiting'] as num?) ?? 0) > 0 ? _Tone.warn : null),
            health('Double-booking conflicts', '${d['open_conflicts']}', ((d['open_conflicts'] as num?) ?? 0) > 0 ? _Tone.warn : null),
            if (cu != null)
              health(cu['trial'] == true ? 'Units on channels (free trial)' : 'Units on channels', cu['limit'] == null ? '${cu['used']}' : '${cu['used']} of ${cu['limit']}',
                  cu['over'] == true ? _Tone.bad : (cu['limit'] != null && (cu['used'] as num) >= (cu['limit'] as num) ? _Tone.warn : null)),
          ]));
          return two
              ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(child: channelsCard), const SizedBox(width: 12), Expanded(child: healthCard)])
              : Column(children: [channelsCard, const SizedBox(height: 12), healthCard]);
        }),
        const SizedBox(height: 16),
        card(
          'Needs attention',
          alerts.isEmpty
              ? Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Row(children: [
                    const Icon(Icons.check_circle, color: AppTheme.success, size: 20),
                    const SizedBox(width: 8),
                    Text('Nothing needs your attention.', style: AppFonts.sans(color: AppTheme.muted)),
                  ]),
                )
              : Column(children: [
                  for (final a in alerts)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        const Icon(Icons.warning_amber_rounded, color: AppTheme.warningInk, size: 20),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text('${a['title']}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                            if ((a['body'] ?? '').toString().isNotEmpty) Text('${a['body']}', style: AppFonts.sans(fontSize: 13.5, color: AppTheme.muted)),
                            Text(_ago(a['created_at'] as String?), style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                          ]),
                        ),
                        TextButton(onPressed: () => _resolve(a), child: const Text('Mark done')),
                      ]),
                    ),
                ]),
        ),
      ]),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.width, required this.label, required this.value, required this.icon, this.tone, this.onTap});
  final double width;
  final String label;
  final String value;
  final IconData icon;
  final _Tone? tone;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final color = switch (tone) {
      _Tone.ok => AppTheme.success,
      _Tone.warn => AppTheme.warningInk,
      _Tone.bad => AppTheme.danger,
      _ => AppTheme.ink,
    };
    return SizedBox(
      width: width,
      child: Material(
        color: Colors.white,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: Color(0xFFDFE3D8))),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(icon, size: 18, color: AppTheme.muted),
                const SizedBox(width: 8),
                Expanded(child: Text(label, style: AppFonts.sans(fontSize: 13, color: AppTheme.muted), overflow: TextOverflow.ellipsis)),
              ]),
              const SizedBox(height: 8),
              Text(value, style: AppFonts.display(fontSize: 24, fontWeight: FontWeight.w600, color: color)),
            ]),
          ),
        ),
      ),
    );
  }
}

// ── Channels ────────────────────────────────────────────────────────────────
const _marks = <String, (Color, String)>{
  'ABB': (Color(0xFFFF5A5F), 'A'),
  'BDC': (Color(0xFF003580), 'B.'),
  'EXP': (Color(0xFFFFC72C), 'E'),
  'AGO': (Color(0xFF5C2D91), 'a'),
  'VRB': (Color(0xFF1C4695), 'V'),
  'GHA': (Color(0xFF4285F4), 'G'),
};

Widget _channelMark(String? code) {
  final (bg, letter) = _marks[code] ?? (AppTheme.forest, (code ?? '?').substring(0, 1));
  return Container(
    width: 34,
    height: 34,
    alignment: Alignment.center,
    decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(9)),
    child: Text(letter, style: AppFonts.sans(fontWeight: FontWeight.w800, fontSize: 15, color: code == 'EXP' ? const Color(0xFF1A1A1A) : Colors.white)),
  );
}

class _Channels extends StatefulWidget {
  const _Channels({super.key, required this.api, required this.property, required this.canWrite, required this.onChanged});
  final ApiClient api;
  final Map property;
  final bool canWrite;
  final VoidCallback onChanged;

  @override
  State<_Channels> createState() => _ChannelsState();
}

class _ChannelsState extends State<_Channels> with _Loader {
  String? _busy;
  String? _frame;

  @override
  Future fetch() => widget.api.get('$_base/channels?property_id=${widget.property['id']}');

  Future<void> _openConnect() async {
    setState(() => _busy = 'connect');
    try {
      final r = (await widget.api.post('$_base/connect-session', {'property_id': widget.property['id'], 'screen': 'channels'}) as Map);
      if (!mounted) return;
      setState(() => _frame = '${r['url']}');
      if (r['synced'] == true) widget.onChanged();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _toggle(Map c) async {
    final active = c['active'] == true;
    if (active) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('Pause ${c['name']}?'),
          content: const Text('This channel stops receiving prices and availability, and guests can\'t book it until you resume.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            TextButton(onPressed: () => Navigator.pop(ctx, true), style: TextButton.styleFrom(foregroundColor: AppTheme.danger), child: const Text('Pause')),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _busy = '${c['id']}');
    try {
      await widget.api.post('$_base/channels/${c['id']}/${active ? 'deactivate' : 'activate'}', {});
      if (mounted) showSnack(context, active ? '${c['name']} paused' : '${c['name']} is live');
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] != true) return ListView(children: [_notConfigured()]);
    if (_frame != null) {
      return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          OutlinedButton.icon(
            onPressed: () {
              setState(() => _frame = null);
              load();
              widget.onChanged();
            },
            icon: const Icon(Icons.arrow_back, size: 18),
            label: const Text('Done'),
          ),
          const SizedBox(width: 10),
          Expanded(child: Text('Connecting ${widget.property['title']}. Sign in to the channel, then match each of your rooms.', style: AppFonts.sans(fontSize: 13.5, color: AppTheme.muted))),
        ]),
        const SizedBox(height: 10),
        Expanded(
          child: Container(
            clipBehavior: Clip.antiAlias,
            decoration: _cardBox(),
            child: embedFrame(
              url: _frame!,
              title: 'Connect a channel',
              fallback: _empty(Icons.open_in_browser, 'Open on the web', 'Connecting a channel needs the web version of Bleiben. Open Channel Manager in your browser to finish.'),
            ),
          ),
        ),
      ]);
    }
    final channels = ((d['channels'] as List?) ?? const []).cast<Map>();
    final offered = ((d['offered'] as List?) ?? const []).cast<Map>();
    final connected = channels.map((c) => c['code']).toSet();
    final draft = widget.property['status'] != 'activated';

    Widget tile(Widget child, {bool dashed = false}) => Container(padding: const EdgeInsets.fromLTRB(16, 14, 16, 8), decoration: _cardBox(dashed: dashed), child: child);

    return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
      if (draft) ...[_banner('Publish this property first. Channels can only sell published properties.'), const SizedBox(height: 16)],
      LayoutBuilder(builder: (context, c) {
        final cols = (c.maxWidth / 260).floor().clamp(1, 4);
        final w = (c.maxWidth - (cols - 1) * 12) / cols;
        return Wrap(spacing: 12, runSpacing: 12, children: [
          for (final ch in channels)
            SizedBox(
              width: w,
              child: tile(Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  _channelMark(ch['code'] as String?),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${ch['name']}', style: AppFonts.sans(fontWeight: FontWeight.w700)),
                      Text('Updated ${_ago(ch['updated_at'] as String?)}', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                    ]),
                  ),
                  _pill(ch['active'] == true ? _Tone.ok : _Tone.idle, ch['active'] == true ? 'Live' : 'Paused'),
                ]),
                if (widget.canWrite)
                  Row(children: [
                    TextButton(onPressed: _busy != null || draft ? null : () => _toggle(ch), child: Text(ch['active'] == true ? 'Pause' : 'Resume')),
                    TextButton(onPressed: _busy != null || draft ? null : _openConnect, child: const Text('Settings')),
                  ]),
              ])),
            ),
          for (final o in offered.where((o) => !connected.contains(o['code'])))
            SizedBox(
              width: w,
              child: tile(
                dashed: true,
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    _channelMark(o['code'] as String?),
                    const SizedBox(width: 10),
                    Expanded(child: Text('${o['name']}', style: AppFonts.sans(fontWeight: FontWeight.w700))),
                    _pill(_Tone.idle, 'Not connected'),
                  ]),
                  if (widget.canWrite)
                    Padding(
                      padding: const EdgeInsets.only(top: 10, bottom: 6),
                      child: OutlinedButton.icon(
                        onPressed: _busy != null || draft ? null : _openConnect,
                        icon: _busy == 'connect' ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.add_link, size: 18),
                        label: const Text('Connect'),
                      ),
                    ),
                ]),
              ),
            ),
        ]);
      }),
      const SizedBox(height: 16),
      Text('After you connect a channel, its bookings import into Reservations and every price, block and booking in Bleiben updates it within a minute.',
          style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
    ]);
  }
}

// ── Mapping ─────────────────────────────────────────────────────────────────
class _Mapping extends StatefulWidget {
  const _Mapping({super.key, required this.api, required this.property, required this.canWrite, required this.onConnect});
  final ApiClient api;
  final Map property;
  final bool canWrite;
  final VoidCallback onConnect;

  @override
  State<_Mapping> createState() => _MappingState();
}

class _MappingState extends State<_Mapping> with _Loader {
  @override
  Future fetch() => widget.api.get('$_base/mapping?property_id=${widget.property['id']}');

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] != true) return ListView(children: [_notConfigured()]);
    final channels = ((d['channels'] as List?) ?? const []).cast<Map>();
    final rooms = ((d['rooms'] as List?) ?? const []).cast<Map>();
    if (d['property']['connected'] != true) {
      return _empty(Icons.account_tree_outlined, 'Not on any channel yet', 'Connect a channel first. Your rooms appear here so you can check each one is matched.',
          action: widget.canWrite ? ElevatedButton(onPressed: widget.onConnect, child: const Text('Go to Channels')) : null);
    }
    var unmapped = 0;
    for (final r in rooms) {
      unmapped += ((r['channels'] as List?) ?? const []).where((c) => c['mapped'] != true).length;
    }
    TextStyle head = AppFonts.sans(fontSize: 12, fontWeight: FontWeight.w600, color: AppTheme.muted, letterSpacing: 0.5);
    return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
      if (d['channels_error'] != null) ...[_banner('Couldn\'t load channels: ${d['channels_error']}'), const SizedBox(height: 12)],
      if (unmapped > 0) ...[
        _banner('$unmapped room ${unmapped == 1 ? 'match is' : 'matches are'} missing. Bookings for unmatched rooms wait until you match them in the channel\'s settings.',
            icon: Icons.link_off),
        const SizedBox(height: 12),
      ],
      Container(
        decoration: _cardBox(),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: DataTable(
            headingRowHeight: 40,
            columns: [
              DataColumn(label: Text('ROOM', style: head)),
              DataColumn(label: Text('UNITS', style: head)),
              DataColumn(label: Text('SENT TO CHANNELS', style: head)),
              for (final c in channels) DataColumn(label: Text('${c['name']}'.toUpperCase(), style: head)),
            ],
            rows: [
              for (final r in rooms)
                DataRow(cells: [
                  DataCell(Text('${r['name']}', style: AppFonts.sans(fontWeight: FontWeight.w600))),
                  DataCell(Text('${r['units']}')),
                  DataCell(r['synced'] == true ? _pill(_Tone.ok, 'Yes · ${_ago(r['synced_at'] as String?)}') : _pill(_Tone.warn, 'Not yet')),
                  for (final c in ((r['channels'] as List?) ?? const []).cast<Map>())
                    DataCell(c['mapped'] == true ? _pill(_Tone.ok, 'Matched') : _pill(_Tone.bad, 'Not matched')),
                ]),
            ],
          ),
        ),
      ),
      if (channels.isEmpty) Padding(padding: const EdgeInsets.all(14), child: Text('No channels connected to this property yet.', style: AppFonts.sans(color: AppTheme.muted))),
      if (widget.canWrite && channels.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton.icon(onPressed: widget.onConnect, icon: const Icon(Icons.edit, size: 18), label: const Text('Fix matches in channel settings')),
          ),
        ),
    ]);
  }
}

String _nights(num n) => '$n night${n == 1 ? '' : 's'}';

// ── Rooms & rates ───────────────────────────────────────────────────────────
class _RoomsRates extends StatefulWidget {
  const _RoomsRates({super.key, required this.api, required this.property, required this.canWrite, required this.onConnect});
  final ApiClient api;
  final Map property;
  final bool canWrite;
  final VoidCallback onConnect;

  @override
  State<_RoomsRates> createState() => _RoomsRatesState();
}

class _RoomsRatesState extends State<_RoomsRates> with _Loader {
  int? _busy;

  @override
  Future fetch() => widget.api.get('$_base/rooms-rates?property_id=${widget.property['id']}');

  Future<void> _fullSync() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Send everything again?'),
        content: const Text("Every room's next 500 days of availability, prices and stay rules go to your channels in one go. You can do this once a day."),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Send everything')),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _busy = -1);
    try {
      final r = (await widget.api.post('$_base/properties/${widget.property['id']}/full-sync', {})) as Map;
      if (mounted) showSnack(context, "Sent ${r['rooms']} room${r['rooms'] == 1 ? '' : 's'} · 500 days");
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _resend(Map room) async {
    setState(() => _busy = (room['id'] as num).toInt());
    try {
      await widget.api.post('$_base/rooms/${room['id']}/resend', {});
      if (mounted) showSnack(context, '${room['name']}: next 12 months sent to your channels');
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] != true) return ListView(children: [_notConfigured()]);
    final rooms = ((d['rooms'] as List?) ?? const []).cast<Map>();
    final connected = d['property']['connected'] == true;

    Widget kv(String k, String v) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(k, style: AppFonts.sans(fontSize: 12, color: AppTheme.muted)),
          const SizedBox(height: 2),
          Text(v, style: AppFonts.sans(fontSize: 14, fontWeight: FontWeight.w600)),
        ]);

    Widget card(Map r, double width) {
      final n = (r['next_30'] as Map).cast<String, dynamic>();
      final range = n['min_price'] == n['max_price'] ? money(n['min_price'] as num) : '${money(n['min_price'] as num)} – ${money(n['max_price'] as num)}';
      final failed = (r['failed'] as num?) ?? 0;
      final pending = (r['pending'] as num?) ?? 0;
      final status = !connected
          ? _pill(_Tone.idle, 'Not connected')
          : failed > 0
              ? _pill(_Tone.bad, '$failed failed')
              : pending > 0
                  ? _pill(_Tone.warn, 'Sending')
                  : r['synced'] == true
                      ? _pill(_Tone.ok, 'In sync')
                      : _pill(_Tone.warn, 'Not sent yet');
      final ruleNights = (n['rule_nights'] as num?) ?? 0;
      final stopNights = (n['stop_sell_nights'] as num?) ?? 0;
      final cols = width >= 360 ? 3 : 2;
      final cellW = ((width - 36 - (cols - 1) * 16) / cols).floorToDouble() - 1;
      return Container(
        width: width,
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
        decoration: _cardBox(),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${r['name']}', style: AppFonts.sans(fontSize: 16, fontWeight: FontWeight.w700)),
                Text('${r['units']} unit${r['units'] == 1 ? '' : 's'} · up to ${r['max_guests']} guests · rate plan “${r['rate_plan']}”',
                    style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
              ]),
            ),
            status,
          ]),
          const Padding(padding: EdgeInsets.symmetric(vertical: 12), child: Divider(height: 1, color: Color(0xFFDFE3D8))),
          Wrap(spacing: 16, runSpacing: 12, children: [
            for (final (k, v) in [
              ('Base price', '${money(r['base_price'] as num)} / night'),
              ('Next 30 days', range),
              ('Custom prices', _nights(n['custom_price_nights'] as num)),
              ('Stay rules', ruleNights > 0 ? '${_nights(ruleNights)}${stopNights > 0 ? ' · $stopNights closed' : ''}' : 'None'),
              ('Blocked / sold out', '${n['blocked_nights']} / ${n['sold_out_nights']} nights'),
              ('Last sent', _ago(r['last_sent_at'] as String?)),
            ])
              SizedBox(width: cellW, child: kv(k, v)),
          ]),
          const SizedBox(height: 8),
          if (widget.canWrite && connected)
            TextButton.icon(
              onPressed: _busy != null ? null : () => _resend(r),
              icon: const Icon(Icons.sync, size: 18),
              label: Text(_busy == r['id'] ? 'Sending…' : 'Send again'),
            ),
        ]),
      );
    }

    return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
      if (!connected) ...[
        _banner("These rooms aren't on any channel yet. Connect a channel and they're sent automatically."),
        if (widget.canWrite) Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: widget.onConnect, child: const Text('Go to Channels'))),
        const SizedBox(height: 12),
      ],
      LayoutBuilder(builder: (context, c) {
        final cols = (c.maxWidth / 380).floor().clamp(1, 3);
        final w = (c.maxWidth - (cols - 1) * 12) / cols;
        return Wrap(spacing: 12, runSpacing: 12, children: [for (final r in rooms) card(r, w)]);
      }),
      if (rooms.isEmpty) _empty(Icons.bed_outlined, 'No rooms yet', 'Add rooms to this property and they appear here.'),
      const SizedBox(height: 12),
      Builder(builder: (context) {
        final prop = (data!['property'] as Map?) ?? const {};
        final isConnected = prop['connected'] == true;
        return Row(children: [
          Expanded(
            child: Text('Prices, blocks and stay rules are set in Calendar. Changes are sent within half a minute, several edits together in one update.',
                style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
          ),
          if (isConnected) ...[
            const SizedBox(width: 10),
            Text(prop['full_sync_at'] != null ? 'Full sync ${_ago(prop['full_sync_at'] as String?)}' : 'No full sync yet', style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
          ],
          if (widget.canWrite && isConnected) ...[
            const SizedBox(width: 8),
            OutlinedButton.icon(
              key: const Key('cm-full-sync'),
              onPressed: _busy != null ? null : _fullSync,
              icon: const Icon(Icons.cloud_sync_outlined, size: 18),
              label: Text(_busy == -1 ? 'Sending…' : 'Full sync'),
            ),
          ],
        ]);
      }),
    ]);
  }
}

// ── Inventory: what channels receive, night by night ────────────────────────
class _Inventory extends StatefulWidget {
  const _Inventory({super.key, required this.api, required this.property, required this.canWrite});
  final ApiClient api;
  final Map property;
  final bool canWrite;

  @override
  State<_Inventory> createState() => _InventoryState();
}

class _InventoryState extends State<_Inventory> with _Loader {
  static const _days = 14;
  final String _today = ymd(DateTime.now());
  late String _from = _today;

  @override
  Future fetch() => widget.api.get('$_base/inventory?property_id=${widget.property['id']}&from=$_from&days=$_days');

  void _shift(int n) {
    final next = ymd(parseYmd(_from).add(Duration(days: n)));
    setState(() => _from = next.compareTo(_today) < 0 ? _today : next);
    load();
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] != true) return ListView(children: [_notConfigured()]);
    final rooms = ((d['rooms'] as List?) ?? const []).cast<Map>();
    final dates = rooms.isEmpty ? <String>[] : ((rooms.first['cells'] as List).cast<Map>()).map((c) => c['date'] as String).toList();
    const labelW = 110.0;
    const cellW = 66.0;
    const line = BorderSide(color: Color(0xFFDFE3D8));

    Widget cell(String text, {Color? color, bool bold = false, double size = 13, Color? bg, double width = cellW, Alignment align = Alignment.center}) => Container(
          width: width,
          height: 36,
          alignment: align,
          padding: const EdgeInsets.symmetric(horizontal: 6),
          decoration: BoxDecoration(color: bg, border: const Border(bottom: line)),
          child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppFonts.sans(fontSize: size, fontWeight: bold ? FontWeight.w600 : FontWeight.w400, color: color ?? AppTheme.ink)),
        );
    String flags(Map c) => [
          if (c['closed_to_arrival'] == true) 'No in',
          if (c['closed_to_departure'] == true) 'No out',
          if (((c['max_stay'] as num?) ?? 0) > 0) 'Max ${c['max_stay']}',
        ].join(' · ');

    final head = Row(children: [
      cell('ROOM', width: labelW, align: Alignment.centerLeft, size: 12, color: AppTheme.muted),
      for (final day in dates)
        Builder(builder: (_) {
          final dt = parseYmd(day);
          final weekend = dt.weekday >= 6;
          return Container(
            width: cellW,
            height: 46,
            decoration: BoxDecoration(color: weekend ? AppTheme.canvas : null, border: const Border(bottom: line)),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              Text(const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][dt.weekday - 1].toUpperCase(),
                  style: AppFonts.sans(fontSize: 11, fontWeight: FontWeight.w600, color: AppTheme.muted)),
              Text('${dt.day}', style: AppFonts.sans(fontSize: 13, fontWeight: FontWeight.w600)),
            ]),
          );
        }),
    ]);

    final body = <Widget>[head];
    for (final r in rooms) {
      final cells = (r['cells'] as List).cast<Map>();
      body.add(Container(
        width: labelW + cellW * dates.length,
        height: 34,
        alignment: Alignment.centerLeft,
        padding: const EdgeInsets.symmetric(horizontal: 6),
        decoration: const BoxDecoration(color: AppTheme.canvas, border: Border(bottom: line)),
        child: Text('${r['name']}', style: AppFonts.sans(fontWeight: FontWeight.w700)),
      ));
      body.add(Row(children: [
        cell('Available', width: labelW, align: Alignment.centerLeft, color: AppTheme.muted),
        for (final c in cells)
          cell(c['stop_sell'] == true ? 'Closed' : (c['blocked'] == true ? '0' : '${c['available']}'),
              color: c['stop_sell'] == true || c['available'] == 0 ? AppTheme.danger : null, bold: c['stop_sell'] == true || c['available'] == 0),
      ]));
      body.add(Row(children: [
        cell('Price', width: labelW, align: Alignment.centerLeft, color: AppTheme.muted),
        for (final c in cells) cell(money(c['price'] as num), size: 12.5),
      ]));
      body.add(Row(children: [
        cell('Min stay', width: labelW, align: Alignment.centerLeft, color: AppTheme.muted),
        for (final c in cells)
          cell('${c['min_stay']}', color: ((c['min_stay'] as num?) ?? 1) > 1 ? AppTheme.terra : AppTheme.muted, bold: ((c['min_stay'] as num?) ?? 1) > 1),
      ]));
      body.add(Row(children: [
        cell('Rules', width: labelW, align: Alignment.centerLeft, color: AppTheme.muted),
        for (final c in cells) cell(flags(c), color: AppTheme.terra, bold: true, size: 11.5),
      ]));
    }

    return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
      _ChannelCheck(api: widget.api, property: widget.property, canWrite: widget.canWrite),
      Row(children: [
        IconButton(tooltip: 'Earlier', onPressed: _from.compareTo(_today) <= 0 ? null : () => _shift(-_days), icon: const Icon(Icons.chevron_left)),
        Text(dates.isEmpty ? '' : '${prettyDate(dates.first)} – ${prettyDate(dates.last)}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
        IconButton(tooltip: 'Later', onPressed: () => _shift(_days), icon: const Icon(Icons.chevron_right)),
        if (_from != _today)
          TextButton(
            onPressed: () {
              setState(() => _from = _today);
              load();
            },
            child: const Text('Today'),
          ),
        const Spacer(),
        if (d['property']['connected'] != true) _pill(_Tone.idle, 'Not on any channel yet'),
      ]),
      const SizedBox(height: 8),
      Container(
        clipBehavior: Clip.antiAlias,
        decoration: _cardBox(),
        child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: body)),
      ),
      const SizedBox(height: 12),
      Text('Exactly what your channels receive for each night. Change it in Calendar; updates reach every channel within a minute.',
          style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
    ]);
  }
}

// ── Bookings: requests waiting for an answer + channel bookings ─────────────
const _requestLabel = {'reservation_request': 'Booking request', 'inquiry': 'Inquiry', 'alteration_request': 'Change request'};
const _declineReasons = [
  ('dates_not_available', "Dates aren't available"),
  ('not_a_good_fit', 'Not a good fit for the space'),
  ('waiting_for_better_reservation', 'Waiting for a better match'),
  ('not_comfortable', 'Not comfortable with this request'),
  ('other', 'Other'),
];

String _stayText(Map r) {
  final a = r['check_in'] as String?;
  final b = r['check_out'] as String?;
  if (a == null || b == null) return '';
  final n = parseYmd(b).difference(parseYmd(a)).inDays;
  return '${prettyDate(a)} → ${prettyDate(b)} · $n night${n == 1 ? '' : 's'}';
}

String _when(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (t == null) return '';
  final h = t.hour % 12 == 0 ? 12 : t.hour % 12;
  return '${prettyDate(ymd(t), year: true)}, $h:${t.minute.toString().padLeft(2, '0')} ${t.hour < 12 ? 'am' : 'pm'}';
}

class _ChannelBookings extends StatefulWidget {
  const _ChannelBookings({super.key, required this.api, required this.property, required this.canWrite});
  final ApiClient api;
  final Map property;
  final bool canWrite;

  @override
  State<_ChannelBookings> createState() => _ChannelBookingsState();
}

class _ChannelBookingsState extends State<_ChannelBookings> with _Loader {
  String _status = 'upcoming';
  final _q = TextEditingController();
  Map<String, dynamic>? _requests;
  String? _requestsError;
  int? _open;
  bool _busy = false;

  @override
  Future fetch() async {
    _loadRequests();
    return widget.api.get('$_base/bookings?property_id=${widget.property['id']}&status=$_status&q=${Uri.encodeQueryComponent(_q.text.trim())}');
  }

  Future<void> _loadRequests() async {
    try {
      final r = ((await widget.api.get('$_base/requests?property_id=${widget.property['id']}')) as Map).cast<String, dynamic>();
      if (mounted) setState(() => (_requests = r, _requestsError = null));
    } catch (e) {
      if (mounted) setState(() => _requestsError = errorText(e));
    }
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _resolve(Map r, String action) async {
    final body = <String, dynamic>{'action': action};
    if (action == 'decline') {
      final v = await _declineDialog();
      if (v == null) return;
      body.addAll(v);
    } else if (action == 'special_offer') {
      final v = await _offerDialog(r['amount'] as num?);
      if (v == null) return;
      body['total_price'] = v;
    } else if (action == 'accept') {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text("Accept ${r['guest_name']}'s request?"),
          content: Text('${_stayText(r)}. The booking is confirmed on the channel and added to Reservations.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Accept')),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _busy = true);
    try {
      await widget.api.post('$_base/requests/${r['id']}/resolve', body);
      if (mounted) {
        showSnack(context, const {'accept': 'Request accepted', 'decline': 'Request declined', 'preapprove': 'Guest pre-approved', 'special_offer': 'Offer sent'}[action] ?? 'Done');
      }
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<Map<String, dynamic>?> _declineDialog() {
    var reason = _declineReasons.first.$1;
    final msg = TextEditingController();
    return showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: const Text('Decline request'),
          content: SizedBox(
            width: 420,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              DropdownButtonFormField<String>(
                initialValue: reason,
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Reason'),
                items: [for (final (v, l) in _declineReasons) DropdownMenuItem(value: v, child: Text(l))],
                onChanged: (v) => set(() => reason = v ?? reason),
              ),
              const SizedBox(height: 12),
              TextField(key: const Key('decline-message'), controller: msg, minLines: 3, maxLines: 5, decoration: const InputDecoration(labelText: 'Message to the guest'), onChanged: (_) => set(() {})),
              const SizedBox(height: 8),
              Text("Declining can't be undone.", style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
            ]),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Back')),
            TextButton(
              onPressed: msg.text.trim().isEmpty ? null : () => Navigator.pop(ctx, {'reason': reason, 'message_to_guest': msg.text.trim()}),
              child: const Text('Decline'),
            ),
          ],
        ),
      ),
    );
  }

  Future<double?> _offerDialog(num? suggested) {
    final price = TextEditingController(text: suggested == null ? '' : '${suggested.round()}');
    return showDialog<double>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Send a special offer'),
        content: SizedBox(
          width: 380,
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            TextField(controller: price, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: 'Total price for the stay')),
            const SizedBox(height: 8),
            Text('The guest can book at this price for these dates.', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Back')),
          TextButton(
            onPressed: () {
              final v = double.tryParse(price.text.trim());
              if (v != null && v > 0) Navigator.pop(ctx, v);
            },
            child: const Text('Send offer'),
          ),
        ],
      ),
    );
  }

  Widget _requestCard(Map r, double width) {
    final inquiry = r['kind'] == 'inquiry';
    final details = [
      _stayText(r),
      if (r['guests'] != null) '${r['guests']} guest${r['guests'] == 1 ? '' : 's'}',
      if (r['amount'] != null) money(r['amount'] as num),
    ].where((x) => x.isNotEmpty).join(' · ');
    return Container(
      width: width,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
      decoration: _cardBox().copyWith(border: const Border(left: BorderSide(color: AppTheme.terra, width: 3))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _channelMark('ABB'),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Text('${r['guest_name']}', style: AppFonts.sans(fontWeight: FontWeight.w700)),
                _pill(r['kind'] == 'reservation_request' ? _Tone.warn : _Tone.idle, _requestLabel[r['kind']] ?? '${r['kind']}'),
              ]),
              Text(details, style: AppFonts.sans(fontSize: 13.5, color: AppTheme.muted)),
              if (r['reply_by'] != null) Text('Reply by ${_when(r['reply_by'] as String?)}', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.warningInk)),
            ]),
          ),
        ]),
        if (widget.canWrite) ...[
          const SizedBox(height: 10),
          Row(children: [
            Expanded(child: ElevatedButton(onPressed: _busy ? null : () => _resolve(r, inquiry ? 'preapprove' : 'accept'), child: Text(inquiry ? 'Pre-approve' : 'Accept'))),
            const SizedBox(width: 8),
            Expanded(child: OutlinedButton(onPressed: _busy ? null : () => _resolve(r, inquiry ? 'special_offer' : 'decline'), child: Text(inquiry ? 'Special offer' : 'Decline'))),
          ]),
        ],
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final pending = ((_requests?['requests'] as List?) ?? const []).cast<Map>();
    final rows = ((data?['bookings'] as List?) ?? const []).cast<Map>();
    final today = ymd(DateTime.now());
    return RefreshIndicator(
      onRefresh: load,
      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        if (_requests?['configured'] == false) ...[_notConfigured(), const SizedBox(height: 12)],
        if (_requestsError != null) Text(_requestsError!, style: AppFonts.sans(color: AppTheme.danger)),
        if (pending.isNotEmpty) ...[
          Text('Waiting for your answer (${pending.length})', style: AppFonts.sans(fontWeight: FontWeight.w700)),
          const SizedBox(height: 10),
          LayoutBuilder(builder: (context, c) {
            final cols = (c.maxWidth / 340).floor().clamp(1, 3);
            final w = (c.maxWidth - (cols - 1) * 12) / cols;
            return Wrap(spacing: 12, runSpacing: 12, children: [for (final r in pending) _requestCard(r, w)]);
          }),
          const SizedBox(height: 16),
        ],
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          for (final (k, label) in const [('upcoming', 'Upcoming'), ('past', 'Past'), ('cancelled', 'Cancelled'), ('', 'All')])
            ChoiceChip(
              label: Text(label),
              selected: _status == k,
              showCheckmark: false,
              onSelected: (_) {
                setState(() => _status = k);
                load();
              },
            ),
          SizedBox(
            width: 240,
            child: TextField(
              controller: _q,
              decoration: const InputDecoration(labelText: 'Search guest or code', isDense: true, prefixIcon: Icon(Icons.search, size: 20)),
              onSubmitted: (_) => load(),
            ),
          ),
        ]),
        const SizedBox(height: 12),
        if (error != null)
          Text(error!, style: AppFonts.sans(color: AppTheme.danger))
        else if (data == null)
          const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
        else if (rows.isEmpty)
          _empty(Icons.luggage_outlined, 'No channel bookings here', "Bookings from Airbnb, Booking.com and other channels appear here, with every change they've had.")
        else
          Container(
            decoration: _cardBox(),
            child: Column(children: [
              for (final b in rows) ...[
                InkWell(
                  onTap: () => setState(() => _open = _open == b['id'] ? null : (b['id'] as num).toInt()),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    child: Row(children: [
                      Expanded(
                        flex: 3,
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(((b['guest_name'] as String?) ?? '').isEmpty ? 'Guest' : '${b['guest_name']}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                          Text([b['ota_code'], b['code']].whereType<String>().join(' · '), style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                        ]),
                      ),
                      Expanded(flex: 2, child: Text('${b['channel']}', style: AppFonts.sans(fontSize: 13.5))),
                      Expanded(flex: 3, child: Text('${prettyDate(b['check_in'] as String)} → ${prettyDate(b['check_out'] as String)}', style: AppFonts.sans(fontSize: 13.5))),
                      Expanded(flex: 2, child: Text(money((b['total'] as num?) ?? 0), style: AppFonts.sans(fontSize: 13.5))),
                      b['status'] == 'cancelled'
                          ? _pill(_Tone.bad, 'Cancelled')
                          : (b['check_out'] as String).compareTo(today) < 0
                              ? _pill(_Tone.idle, 'Stayed')
                              : _pill(_Tone.ok, 'Confirmed'),
                      const SizedBox(width: 8),
                      Icon(_open == b['id'] ? Icons.expand_less : Icons.expand_more, color: AppTheme.muted, size: 20),
                    ]),
                  ),
                ),
                if (_open == b['id'])
                  Container(
                    width: double.infinity,
                    color: AppTheme.canvas,
                    padding: const EdgeInsets.fromLTRB(18, 10, 18, 12),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      for (final e in ((b['history'] as List?) ?? const []).cast<Map>())
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 5),
                          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Container(width: 8, height: 8, margin: const EdgeInsets.only(top: 6, right: 10), decoration: const BoxDecoration(color: AppTheme.terra, shape: BoxShape.circle)),
                            Expanded(
                              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                Text('${e['action']} · ${e['by']}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                                Text([e['detail'], _ago(e['at'] as String?)].where((x) => x != null && '$x'.isNotEmpty).join(' · '), style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                              ]),
                            ),
                          ]),
                        ),
                      if (((b['history'] as List?) ?? const []).isEmpty) Text('No changes recorded.', style: AppFonts.sans(color: AppTheme.muted)),
                    ]),
                  ),
                const Divider(height: 1, color: Color(0xFFDFE3D8)),
              ],
            ]),
          ),
      ]),
    );
  }
}

// ── Messages: guest conversations from every channel ────────────────────────
class _Messages extends StatefulWidget {
  const _Messages({super.key, required this.api, required this.property, required this.canWrite});
  final ApiClient api;
  final Map property;
  final bool canWrite;

  @override
  State<_Messages> createState() => _MessagesState();
}

class _MessagesState extends State<_Messages> with _Loader {
  String? _active;
  Map<String, dynamic>? _convo;
  String? _convoError;
  final _text = TextEditingController();
  final _scroll = ScrollController();
  bool _sending = false;

  @override
  Future fetch() => widget.api.get('$_base/threads?property_id=${widget.property['id']}');

  @override
  void dispose() {
    _text.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _openThread(String id) async {
    setState(() => (_active = id, _convo = null, _convoError = null));
    try {
      final r = ((await widget.api.get('$_base/threads/$id/messages')) as Map).cast<String, dynamic>();
      if (!mounted || _active != id) return;
      setState(() => _convo = r);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
      });
    } catch (e) {
      if (mounted) setState(() => _convoError = errorText(e));
    }
  }

  Future<void> _send() async {
    final id = _active;
    if (id == null || _text.text.trim().isEmpty) return;
    setState(() => _sending = true);
    try {
      await widget.api.post('$_base/threads/$id/messages', {'text': _text.text.trim()});
      _text.clear();
      await _openThread(id);
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _close() async {
    final id = _active;
    if (id == null) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Close this conversation?'),
        content: const Text('It moves out of your open conversations. The guest can still write again.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Close')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await widget.api.post('$_base/threads/$id/close', {});
      if (mounted) showSnack(context, 'Conversation closed');
      load();
      _openThread(id);
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    }
  }

  Widget _threadList(List<Map> list) => ListView.separated(
        itemCount: list.length,
        separatorBuilder: (context, index) => const Divider(height: 1, color: Color(0xFFDFE3D8)),
        itemBuilder: (context, i) {
          final t = list[i];
          final active = t['id'] == _active;
          final booking = t['booking'] as Map?;
          return Material(
            color: active ? AppTheme.sage : Colors.transparent,
            child: InkWell(
              onTap: () => _openThread('${t['id']}'),
              child: Container(
                padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                decoration: BoxDecoration(border: Border(left: BorderSide(color: active ? AppTheme.terra : Colors.transparent, width: 3))),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Expanded(child: Text('${t['title']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: AppFonts.sans(fontWeight: FontWeight.w600))),
                    Text(_ago(t['last_message_at'] as String?), style: AppFonts.sans(fontSize: 12, color: AppTheme.muted)),
                  ]),
                  Row(children: [
                    Expanded(
                      child: Text(((t['last_message'] as String?) ?? '').isEmpty ? '—' : '${t['last_message']}',
                          maxLines: 1, overflow: TextOverflow.ellipsis, style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
                    ),
                    if (t['closed'] == true) _pill(_Tone.idle, 'Closed'),
                  ]),
                  Text(
                    [t['channel'], if (booking != null) '${prettyDate(booking['check_in'] as String)} → ${prettyDate(booking['check_out'] as String)}'].where((x) => x != null && '$x'.isNotEmpty).join(' · '),
                    style: AppFonts.sans(fontSize: 12, color: AppTheme.hint),
                  ),
                ]),
              ),
            ),
          );
        },
      );

  Widget _conversation(bool wide) {
    if (_active == null) return _empty(Icons.chat_outlined, 'Pick a conversation', 'Replies go back to the guest on the channel they wrote from.');
    if (_convoError != null) return Center(child: Text(_convoError!, style: AppFonts.sans(color: AppTheme.danger)));
    final convo = _convo;
    if (convo == null) return const Center(child: CircularProgressIndicator());
    final thread = (convo['thread'] as Map?) ?? const {};
    final messages = ((convo['messages'] as List?) ?? const []).cast<Map>();
    final booking = thread['booking'] as Map?;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Container(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Color(0xFFDFE3D8)))),
        child: Row(children: [
          if (!wide) IconButton(tooltip: 'Back', onPressed: () => setState(() => _active = null), icon: const Icon(Icons.arrow_back)),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${thread['title']}', style: AppFonts.sans(fontWeight: FontWeight.w700)),
              Text([thread['channel'], if (booking != null) 'Booking ${booking['code']}'].where((x) => x != null && '$x'.isNotEmpty).join(' · '),
                  style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
            ]),
          ),
          if (widget.canWrite && thread['closed'] != true) TextButton(onPressed: _close, child: const Text('Close')),
        ]),
      ),
      Expanded(
        child: Container(
          color: AppTheme.canvas,
          child: ListView(controller: _scroll, padding: const EdgeInsets.all(16), children: [
            for (final m in messages)
              Align(
                alignment: m['sender'] == 'host' ? Alignment.centerRight : (m['sender'] == 'guest' ? Alignment.centerLeft : Alignment.center),
                child: Container(
                  constraints: const BoxConstraints(maxWidth: 460),
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.fromLTRB(12, 9, 12, 8),
                  decoration: m['sender'] == 'system'
                      ? null
                      : BoxDecoration(
                          color: m['sender'] == 'host' ? AppTheme.forest : Colors.white,
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(color: m['sender'] == 'host' ? AppTheme.forest : const Color(0xFFDFE3D8)),
                        ),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    if (((m['text'] as String?) ?? '').isNotEmpty)
                      Text('${m['text']}', style: AppFonts.sans(fontSize: 14, color: m['sender'] == 'host' ? Colors.white : (m['sender'] == 'system' ? AppTheme.muted : AppTheme.ink))),
                    for (final _ in ((m['attachments'] as List?) ?? const []))
                      Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.attach_file, size: 16, color: m['sender'] == 'host' ? Colors.white : AppTheme.forest),
                        Text('Attachment', style: AppFonts.sans(fontSize: 13, color: m['sender'] == 'host' ? Colors.white : AppTheme.forest)),
                      ]),
                    const SizedBox(height: 3),
                    Text(_when(m['at'] as String?), style: AppFonts.sans(fontSize: 11, color: m['sender'] == 'host' ? const Color(0xB3FFFFFF) : AppTheme.hint)),
                  ]),
                ),
              ),
          ]),
        ),
      ),
      if (widget.canWrite)
        Container(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
          decoration: const BoxDecoration(border: Border(top: BorderSide(color: Color(0xFFDFE3D8)))),
          child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Expanded(
              child: TextField(
                key: const Key('cm-reply'),
                controller: _text,
                minLines: 1,
                maxLines: 4,
                decoration: const InputDecoration(labelText: 'Write a reply', isDense: true),
                onChanged: (_) => setState(() {}),
              ),
            ),
            const SizedBox(width: 8),
            ElevatedButton.icon(onPressed: _sending || _text.text.trim().isEmpty ? null : _send, icon: const Icon(Icons.send, size: 18), label: const Text('Send')),
          ]),
        ),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] == false) return ListView(children: [_notConfigured()]);
    if (d['connected'] == false) return _empty(Icons.forum_outlined, 'Not on any channel yet', 'Connect a channel in the Channels tab. Guest messages from Airbnb and Booking.com then appear here.');
    final list = ((d['threads'] as List?) ?? const []).cast<Map>();
    if (list.isEmpty) return _empty(Icons.forum_outlined, 'No guest messages yet', 'Messages from your channel guests appear here, and your replies go back to the same channel.');
    final wide = MediaQuery.sizeOf(context).width >= 900;
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      clipBehavior: Clip.antiAlias,
      decoration: _cardBox(),
      child: wide
          ? Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              SizedBox(width: 320, child: _threadList(list)),
              const VerticalDivider(width: 1, color: Color(0xFFDFE3D8)),
              Expanded(child: _conversation(true)),
            ])
          : (_active == null ? _threadList(list) : _conversation(false)),
    );
  }
}

// ── Reviews ─────────────────────────────────────────────────────────────────
class _Reviews extends StatefulWidget {
  const _Reviews({super.key, required this.api, required this.property, required this.canWrite});
  final ApiClient api;
  final Map property;
  final bool canWrite;

  @override
  State<_Reviews> createState() => _ReviewsState();
}

class _ReviewsState extends State<_Reviews> with _Loader {
  String? _replying;
  final _text = TextEditingController();
  bool _busy = false;

  @override
  Future fetch() => widget.api.get('$_base/reviews?property_id=${widget.property['id']}');

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _reply(Map rv) async {
    setState(() => _busy = true);
    try {
      await widget.api.post('$_base/reviews/${rv['id']}/reply', {'text': _text.text.trim()});
      if (mounted) showSnack(context, 'Reply posted');
      setState(() => _replying = null);
      _text.clear();
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _reviewGuest(Map rv) async {
    final scores = {'cleanliness': 5, 'communication': 5, 'respect_house_rules': 5};
    final pub = TextEditingController();
    final priv = TextEditingController();
    var recommend = true;
    final body = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: Text('Review ${rv['guest_name']}'),
          content: SizedBox(
            width: 440,
            child: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                for (final (k, label) in const [('cleanliness', 'Cleanliness'), ('communication', 'Communication'), ('respect_house_rules', 'Followed house rules')])
                  Row(children: [
                    Expanded(child: Text(label)),
                    for (var i = 1; i <= 5; i++)
                      IconButton(
                        visualDensity: VisualDensity.compact,
                        padding: EdgeInsets.zero,
                        tooltip: '$i star${i == 1 ? '' : 's'}',
                        onPressed: () => set(() => scores[k] = i),
                        icon: Icon(i <= scores[k]! ? Icons.star_rounded : Icons.star_outline_rounded, color: i <= scores[k]! ? const Color(0xFFE0A32E) : AppTheme.hint),
                      ),
                  ]),
                const SizedBox(height: 8),
                TextField(controller: pub, minLines: 3, maxLines: 5, decoration: const InputDecoration(labelText: 'Public review'), onChanged: (_) => set(() {})),
                const SizedBox(height: 8),
                TextField(controller: priv, minLines: 2, maxLines: 4, decoration: const InputDecoration(labelText: 'Private note to the guest (optional)')),
                CheckboxListTile(
                  value: recommend,
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                  title: const Text("I'd host this guest again"),
                  onChanged: (v) => set(() => recommend = v ?? true),
                ),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Back')),
            TextButton(
              onPressed: pub.text.trim().isEmpty
                  ? null
                  : () => Navigator.pop(ctx, {
                        'scores': scores,
                        'public_review': pub.text.trim(),
                        if (priv.text.trim().isNotEmpty) 'private_review': priv.text.trim(),
                        'recommend': recommend,
                      }),
              child: const Text('Send review'),
            ),
          ],
        ),
      ),
    );
    if (body == null) return;
    try {
      await widget.api.post('$_base/reviews/${rv['id']}/guest-review', body);
      if (mounted) showSnack(context, 'Review of ${rv['guest_name']} sent');
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] == false) return ListView(children: [_notConfigured()]);
    if (d['connected'] == false) return _empty(Icons.reviews_outlined, 'Not on any channel yet', 'Connect a channel in the Channels tab. Guest reviews then appear here.');
    final reviews = ((d['reviews'] as List?) ?? const []).cast<Map>();
    final unanswered = (d['unanswered'] as num?) ?? 0;
    return RefreshIndicator(
      onRefresh: load,
      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        LayoutBuilder(builder: (context, c) {
          final w = c.maxWidth >= 640 ? 200.0 : (c.maxWidth - 12) / 2;
          return Wrap(spacing: 12, runSpacing: 12, children: [
            _Stat(width: w, label: 'Average score', value: d['average'] == null ? '—' : '${d['average']} / 10', icon: Icons.star_outline_rounded),
            _Stat(width: w, label: 'Reviews', value: '${d['total'] ?? reviews.length}', icon: Icons.reviews_outlined),
            _Stat(width: w, label: 'Waiting for a reply', value: '$unanswered', icon: Icons.rate_review_outlined, tone: unanswered > 0 ? _Tone.warn : _Tone.ok),
          ]);
        }),
        const SizedBox(height: 12),
        if (reviews.isEmpty) _empty(Icons.reviews_outlined, 'No reviews yet', 'Reviews guests leave on your channels appear here, and you can reply to them.'),
        for (final rv in reviews)
          Container(
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 12),
            decoration: _cardBox(),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                      Text('${rv['guest_name']}', style: AppFonts.sans(fontWeight: FontWeight.w700)),
                      Text([rv['channel'], if (rv['received_at'] != null) prettyDate('${rv['received_at']}'.substring(0, 10))].where((x) => x != null && '$x'.isNotEmpty).join(' · '),
                          style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
                    ]),
                    if (((rv['scores'] as List?) ?? const []).isNotEmpty)
                      Text(((rv['scores'] as List).cast<Map>()).map((sc) => '${'${sc['category']}'.replaceAll('_', ' ')} ${sc['score']}').join(' · '),
                          style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                  ]),
                ),
                if (rv['score'] != null)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                    decoration: BoxDecoration(color: AppTheme.forest, borderRadius: BorderRadius.circular(10)),
                    child: Text('${rv['score']}', style: AppFonts.sans(color: Colors.white, fontWeight: FontWeight.w700)),
                  ),
              ]),
              if (((rv['content'] as String?) ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: Text('${rv['content']}')),
              if (rv['reply'] != null)
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(top: 10),
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                  decoration: BoxDecoration(color: AppTheme.canvas, borderRadius: BorderRadius.circular(10), border: const Border(left: BorderSide(color: AppTheme.forest, width: 3))),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('Your reply', style: AppFonts.sans(fontSize: 12.5, fontWeight: FontWeight.w600, color: AppTheme.forest)),
                    Text('${rv['reply']}'),
                  ]),
                ),
              if (widget.canWrite && _replying == rv['id']) ...[
                const SizedBox(height: 10),
                TextField(controller: _text, minLines: 3, maxLines: 6, decoration: const InputDecoration(labelText: 'Your public reply'), onChanged: (_) => setState(() {})),
                const SizedBox(height: 8),
                Wrap(spacing: 8, children: [
                  ElevatedButton(onPressed: _busy || _text.text.trim().isEmpty ? null : () => _reply(rv), child: const Text('Post reply')),
                  TextButton(onPressed: () => setState(() => _replying = null), child: const Text('Cancel')),
                ]),
              ] else if (widget.canWrite) ...[
                const SizedBox(height: 6),
                Wrap(spacing: 8, children: [
                  if (rv['replied'] != true)
                    OutlinedButton.icon(
                      onPressed: () => setState(() {
                        _replying = '${rv['id']}';
                        _text.clear();
                      }),
                      icon: const Icon(Icons.reply, size: 18),
                      label: const Text('Reply'),
                    ),
                  if (rv['can_review_guest'] == true)
                    TextButton.icon(onPressed: () => _reviewGuest(rv), icon: const Icon(Icons.person_outline, size: 18), label: const Text('Review guest')),
                ]),
              ],
            ]),
          ),
      ]),
    );
  }
}

// ── Rules: per-channel prices, stricter stays, close-outs and caps ──────────
const _ruleKindLabel = {
  'channel_plan': 'Price & minimum stay',
  'close_out': 'Close dates',
  'max_availability': 'Limit rooms',
  'availability_offset': 'Hold rooms back',
};
const _weekdays = [('mo', 'Mon'), ('tu', 'Tue'), ('we', 'Wed'), ('th', 'Thu'), ('fr', 'Fri'), ('sa', 'Sat'), ('su', 'Sun')];
String _nightsText(num n) => '$n night${n == 1 ? '' : 's'}';

String _ruleSummary(Map r) {
  if (r['kind'] == 'channel_plan') {
    final pct = (r['markup_percent'] as num?) ?? 0;
    final extra = (r['extra_min_stay'] as num?) ?? 0;
    return [
      if (pct != 0) 'Prices ${pct > 0 ? '+' : ''}$pct%',
      if (extra > 0) '+${_nightsText(extra)} minimum stay',
    ].join(' · ');
  }
  final v = (r['value'] as num?) ?? 0;
  final what = r['kind'] == 'close_out'
      ? 'Closed'
      : r['kind'] == 'max_availability'
          ? 'At most $v room${v == 1 ? '' : 's'} for sale'
          : '$v room${v == 1 ? '' : 's'} held back';
  final days = ((r['days'] as List?) ?? const []).cast<String>();
  final dayText = days.isNotEmpty && days.length < 7 ? ' · ${days.map((d) => _weekdays.firstWhere((w) => w.$1 == d).$2).join(', ')}' : '';
  final dates = r['end_date'] != null ? '${prettyDate(r['start_date'] as String)} → ${prettyDate(r['end_date'] as String)}' : 'From ${prettyDate(r['start_date'] as String)}';
  return '$what · $dates$dayText';
}

class _Rules extends StatefulWidget {
  const _Rules({super.key, required this.api, required this.property, required this.canWrite, required this.onConnect});
  final ApiClient api;
  final Map property;
  final bool canWrite;
  final VoidCallback onConnect;

  @override
  State<_Rules> createState() => _RulesState();
}

class _RulesState extends State<_Rules> with _Loader {
  bool _busy = false;

  @override
  Future fetch() => widget.api.get('$_base/rules?property_id=${widget.property['id']}');

  Future<void> _edit(Map? rule) async {
    final d = data!;
    final channels = ((d['channels'] as List?) ?? const []).cast<Map>();
    final rooms = ((d['rooms'] as List?) ?? const []).cast<Map>();
    var kind = (rule?['kind'] as String?) ?? 'channel_plan';
    var channel = '${rule?['channel_id'] ?? channels.first['id']}';
    final markup = TextEditingController(text: rule?['markup_percent'] != null ? '${rule!['markup_percent']}' : '');
    final extra = TextEditingController(text: (rule?['extra_min_stay'] ?? 0) == 0 ? '' : '${rule!['extra_min_stay']}');
    final value = TextEditingController(text: '${rule?['value'] ?? 1}');
    final start = TextEditingController(text: (rule?['start_date'] as String?) ?? ymd(DateTime.now()));
    final end = TextEditingController(text: (rule?['end_date'] as String?) ?? '');
    final days = <String>{...((rule?['days'] as List?) ?? const []).cast<String>()};
    final roomIds = <int>{...((rule?['room_ids'] as List?) ?? const []).map((e) => (e as num).toInt())};

    final body = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) {
          final plan = kind == 'channel_plan';
          return AlertDialog(
            title: Text(rule == null ? 'New channel rule' : 'Edit rule'),
            content: SizedBox(
              width: 460,
              child: SingleChildScrollView(
                child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                  if (rule == null) ...[
                    DropdownButtonFormField<String>(
                      initialValue: kind,
                      isExpanded: true,
                      decoration: const InputDecoration(labelText: 'Rule'),
                      items: [for (final e in _ruleKindLabel.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                      onChanged: (v) => set(() => kind = v ?? kind),
                    ),
                    const SizedBox(height: 12),
                  ],
                  DropdownButtonFormField<String>(
                    initialValue: channel,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Channel'),
                    items: [for (final c in channels) DropdownMenuItem(value: '${c['id']}', child: Text('${c['name']}'))],
                    onChanged: (v) => set(() => channel = v ?? channel),
                  ),
                  const SizedBox(height: 12),
                  if (plan) ...[
                    TextField(
                      controller: markup,
                      keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true),
                      decoration: const InputDecoration(labelText: 'Change prices by (%)', helperText: 'For example 15 to charge 15% more, or -10 for 10% less.'),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: extra,
                      keyboardType: TextInputType.number,
                      decoration: const InputDecoration(labelText: 'Extra nights on minimum stay', helperText: 'Added to your Calendar minimum stay, for this channel only.'),
                    ),
                  ] else ...[
                    if (kind != 'close_out') ...[
                      TextField(
                        controller: value,
                        keyboardType: TextInputType.number,
                        decoration: InputDecoration(labelText: kind == 'max_availability' ? 'Most rooms to sell on this channel' : 'Rooms to hold back from this channel'),
                      ),
                      const SizedBox(height: 12),
                    ],
                    Row(children: [
                      Expanded(child: TextField(controller: start, decoration: const InputDecoration(labelText: 'From (YYYY-MM-DD)'))),
                      const SizedBox(width: 10),
                      Expanded(child: TextField(controller: end, decoration: const InputDecoration(labelText: 'Until (optional)'))),
                    ]),
                    const SizedBox(height: 12),
                    Text('Days (none picked = every day)', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                    const SizedBox(height: 6),
                    Wrap(spacing: 6, runSpacing: 6, children: [
                      for (final (k, l) in _weekdays)
                        FilterChip(label: Text(l), selected: days.contains(k), showCheckmark: false, onSelected: (on) => set(() => on ? days.add(k) : days.remove(k))),
                    ]),
                    if (rooms.length > 1) ...[
                      const SizedBox(height: 12),
                      Text('Rooms (none picked = all rooms)', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                      const SizedBox(height: 6),
                      Wrap(spacing: 6, runSpacing: 6, children: [
                        for (final r in rooms)
                          FilterChip(
                            label: Text('${r['name']}'),
                            selected: roomIds.contains((r['id'] as num).toInt()),
                            showCheckmark: false,
                            onSelected: (on) => set(() => on ? roomIds.add((r['id'] as num).toInt()) : roomIds.remove((r['id'] as num).toInt())),
                          ),
                      ]),
                    ],
                  ],
                ]),
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
              TextButton(
                onPressed: () => Navigator.pop(ctx, <String, dynamic>{
                  'kind': kind,
                  'channel_id': channel,
                  if (plan) ...{
                    'markup_percent': double.tryParse(markup.text.trim()) ?? 0,
                    'extra_min_stay': int.tryParse(extra.text.trim()) ?? 0,
                  } else ...{
                    'start_date': start.text.trim(),
                    'end_date': end.text.trim().isEmpty ? null : end.text.trim(),
                    'days': days.toList(),
                    'room_ids': roomIds.toList(),
                    if (kind != 'close_out') 'value': int.tryParse(value.text.trim()) ?? -1,
                  },
                }),
                child: Text(rule == null ? 'Add rule' : 'Save'),
              ),
            ],
          );
        },
      ),
    );
    if (body == null) return;
    setState(() => _busy = true);
    try {
      final saved = (rule == null
          ? await widget.api.post('$_base/rules', {...body, 'property_id': widget.property['id']})
          : await widget.api.put('$_base/rules/${rule['id']}', body)) as Map;
      if (mounted) showSnack(context, saved['status'] == 'sent' ? 'Sent to ${saved['channel']}' : "Saved, but ${saved['channel']} didn't accept it yet");
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _remove(Map rule) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove this rule?'),
        content: Text('${rule['channel']} goes back to your normal prices and availability.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('Remove', style: AppFonts.sans(color: AppTheme.danger))),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _busy = true);
    try {
      await widget.api.delete('$_base/rules/${rule['id']}');
      if (mounted) showSnack(context, 'Rule removed');
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] != true) return ListView(children: [_notConfigured()]);
    final channels = ((d['channels'] as List?) ?? const []).cast<Map>();
    final rooms = ((d['rooms'] as List?) ?? const []).cast<Map>();
    final rules = ((d['rules'] as List?) ?? const []).cast<Map>();
    if (d['connected'] != true || channels.isEmpty) {
      return _empty(Icons.tune, 'Connect a channel first', 'Rules change prices, minimum stays and availability on one channel without touching the others.',
          action: widget.canWrite ? OutlinedButton(onPressed: widget.onConnect, child: const Text('Go to Channels')) : null);
    }
    return RefreshIndicator(
      onRefresh: load,
      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        Row(children: [
          Expanded(child: Text('Rules apply to one channel only. Your Calendar prices and rules stay the base for every channel.', style: AppFonts.sans(color: AppTheme.muted))),
          if (widget.canWrite) ...[
            const SizedBox(width: 12),
            SizedBox(width: 150, child: ElevatedButton.icon(onPressed: _busy ? null : () => _edit(null), icon: const Icon(Icons.add, size: 18), label: const Text('New rule'))),
          ],
        ]),
        const SizedBox(height: 12),
        if (rules.isEmpty)
          _empty(Icons.tune, 'No channel rules yet', 'For example: Airbnb prices 15% higher, two extra nights on Booking.com, or close Expedia over a festival weekend.')
        else
          LayoutBuilder(builder: (context, c) {
            final cols = (c.maxWidth / 360).floor().clamp(1, 3);
            final w = (c.maxWidth - (cols - 1) * 12) / cols;
            return Wrap(spacing: 12, runSpacing: 12, children: [
              for (final r in rules)
                Container(
                  width: w,
                  padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
                  decoration: _cardBox(),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      _channelMark(r['channel_code'] as String?),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('${r['channel']} · ${_ruleKindLabel[r['kind']] ?? r['kind']}', style: AppFonts.sans(fontWeight: FontWeight.w700)),
                          Text(_ruleSummary(r), style: AppFonts.sans(fontSize: 13.5, color: AppTheme.muted)),
                          if (r['kind'] != 'channel_plan' && ((r['rooms'] as List?) ?? const []).length < rooms.length)
                            Text(((r['rooms'] as List?) ?? const []).join(', '), style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                        ]),
                      ),
                      r['status'] == 'sent' ? _pill(_Tone.ok, 'Live') : r['status'] == 'failed' ? _pill(_Tone.bad, 'Not sent') : _pill(_Tone.warn, 'Sending'),
                    ]),
                    if (r['error'] != null && r['status'] != 'sent')
                      Padding(padding: const EdgeInsets.only(top: 8), child: Text('${r['error']}', style: AppFonts.sans(fontSize: 13, color: AppTheme.danger))),
                    if (r['kind'] == 'channel_plan' && ((r['rate_plans'] as List?) ?? const []).isNotEmpty)
                      Container(
                        margin: const EdgeInsets.only(top: 10),
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        decoration: BoxDecoration(color: AppTheme.canvas, borderRadius: BorderRadius.circular(10)),
                        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          const Icon(Icons.info_outline, size: 16, color: AppTheme.muted),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              "In ${r['channel']}'s settings (Channels tab), map your rooms to: ${((r['rate_plans'] as List).cast<Map>()).map((p) => '“${p['title']}”').join(', ')}.",
                              style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted),
                            ),
                          ),
                        ]),
                      ),
                    if (widget.canWrite) ...[
                      const SizedBox(height: 10),
                      Wrap(spacing: 6, children: [
                        OutlinedButton.icon(onPressed: _busy ? null : () => _edit(r), icon: const Icon(Icons.edit_outlined, size: 16), label: Text(r['status'] == 'failed' ? 'Edit & send again' : 'Edit')),
                        TextButton(onPressed: _busy ? null : () => _remove(r), child: Text('Remove', style: AppFonts.sans(color: AppTheme.danger))),
                      ]),
                    ],
                  ]),
                ),
            ]);
          }),
      ]),
    );
  }
}

// ── Content: what channels show on the listing ──────────────────────────────
const _contentLabel = {'photos': 'Photos', 'amenities': 'Amenities', 'policy': 'House rules & policy', 'taxes': 'Taxes & fees'};
const _taxTypes = [('tax', 'Tax'), ('fee', 'Fee'), ('city_tax', 'City tax')];
const _taxLogic = [
  ('percent', '% of the price'),
  ('per_night', 'Per night'),
  ('per_booking', 'Per booking'),
  ('per_person_per_night', 'Per guest per night'),
  ('per_person', 'Per guest'),
];

class _Content extends StatefulWidget {
  const _Content({super.key, required this.api, required this.property, required this.canWrite, required this.onConnect});
  final ApiClient api;
  final Map property;
  final bool canWrite;
  final VoidCallback onConnect;

  @override
  State<_Content> createState() => _ContentState();
}

class _ContentState extends State<_Content> with _Loader {
  String? _busy;

  @override
  Future fetch() => widget.api.get('$_base/content?property_id=${widget.property['id']}');

  Future<void> _push(List<String> sections) async {
    setState(() => _busy = sections.length > 1 ? 'all' : sections.first);
    try {
      final r = (await widget.api.post('$_base/content/push', {'property_id': widget.property['id'], 'sections': sections})) as Map;
      final failed = ((r['results'] as Map?) ?? const {}).entries.where((e) => (e.value as Map)['ok'] != true).map((e) => _contentLabel[e.key]!.toLowerCase()).toList();
      if (mounted) showSnack(context, failed.isEmpty ? 'Sent to your channels' : "Couldn't send ${failed.join(', ')}");
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _editTaxes() async {
    final rows = (((data!['taxes'] as Map)['items'] as List?) ?? const [])
        .cast<Map>()
        .map((t) => {'title': TextEditingController(text: '${t['title']}'), 'type': t['type'], 'logic': t['logic'], 'rate': TextEditingController(text: '${t['rate']}'), 'is_inclusive': t['is_inclusive'] == true})
        .toList();
    final out = await showDialog<List<Map<String, dynamic>>>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => AlertDialog(
          title: const Text('Taxes & fees'),
          content: SizedBox(
            width: 560,
            child: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (rows.isEmpty) Text('No taxes or fees. Add one if your channels should charge it.', style: AppFonts.sans(color: AppTheme.muted)),
                for (final (i, t) in rows.indexed)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                      SizedBox(width: 150, child: TextField(controller: t['title'] as TextEditingController, decoration: const InputDecoration(labelText: 'Name', isDense: true))),
                      SizedBox(
                        width: 110,
                        child: DropdownButtonFormField<String>(
                          initialValue: t['type'] as String,
                          isExpanded: true,
                          decoration: const InputDecoration(labelText: 'Type', isDense: true),
                          items: [for (final (v, l) in _taxTypes) DropdownMenuItem(value: v, child: Text(l))],
                          onChanged: (v) => set(() => t['type'] = v),
                        ),
                      ),
                      SizedBox(
                        width: 170,
                        child: DropdownButtonFormField<String>(
                          initialValue: t['logic'] as String,
                          isExpanded: true,
                          decoration: const InputDecoration(labelText: 'Charged', isDense: true),
                          items: [for (final (v, l) in _taxLogic) DropdownMenuItem(value: v, child: Text(l))],
                          onChanged: (v) => set(() => t['logic'] = v),
                        ),
                      ),
                      SizedBox(
                        width: 80,
                        child: TextField(
                          controller: t['rate'] as TextEditingController,
                          keyboardType: const TextInputType.numberWithOptions(decimal: true),
                          decoration: InputDecoration(labelText: t['logic'] == 'percent' ? '%' : 'Amount', isDense: true),
                        ),
                      ),
                      Row(mainAxisSize: MainAxisSize.min, children: [
                        Checkbox(value: t['is_inclusive'] as bool, onChanged: (v) => set(() => t['is_inclusive'] = v ?? false)),
                        const Text('In the price'),
                      ]),
                      IconButton(tooltip: 'Remove', onPressed: () => set(() => rows.removeAt(i)), icon: const Icon(Icons.delete_outline)),
                    ]),
                  ),
                OutlinedButton.icon(
                  onPressed: () => set(() => rows.add({'title': TextEditingController(), 'type': 'tax', 'logic': 'percent', 'rate': TextEditingController(), 'is_inclusive': false})),
                  icon: const Icon(Icons.add, size: 18),
                  label: const Text('Add tax or fee'),
                ),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
            TextButton(
              onPressed: () => Navigator.pop(ctx, [
                for (final t in rows)
                  {
                    'title': (t['title'] as TextEditingController).text.trim(),
                    'type': t['type'],
                    'logic': t['logic'],
                    'rate': double.tryParse((t['rate'] as TextEditingController).text.trim()) ?? -1,
                    'is_inclusive': t['is_inclusive'],
                  },
              ]),
              child: const Text('Save'),
            ),
          ],
        ),
      ),
    );
    if (out == null) return;
    try {
      await widget.api.put('$_base/content/taxes', {'property_id': widget.property['id'], 'taxes': out});
      if (mounted) showSnack(context, 'Taxes saved. Send them to update your channels.');
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    }
  }

  Widget _status(Map? s) {
    if (s == null) return _pill(_Tone.idle, 'Not sent yet');
    final failed = s['error'] != null && (s['sent_at'] == null || '${s['failed_at']}'.compareTo('${s['sent_at']}') > 0);
    return failed ? _pill(_Tone.bad, 'Not sent') : _pill(_Tone.ok, 'Sent ${_ago(s['sent_at'] as String?)}');
  }

  Widget _section(String key, Widget child, {Widget? extra}) {
    final s = (data![key] as Map)['status'] as Map?;
    final failed = s != null && s['error'] != null && (s['sent_at'] == null || '${s['failed_at']}'.compareTo('${s['sent_at']}') > 0);
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.fromLTRB(18, 14, 18, 14),
      decoration: _cardBox(),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text(_contentLabel[key]!, style: AppFonts.sans(fontWeight: FontWeight.w700, fontSize: 16))),
          _status(s),
          if (extra != null) ...[const SizedBox(width: 8), extra],
          if (widget.canWrite && data!['connected'] == true)
            TextButton.icon(onPressed: _busy != null ? null : () => _push([key]), icon: const Icon(Icons.sync, size: 18), label: Text(_busy == key ? 'Sending…' : 'Send')),
        ]),
        if (failed) Text('${s['error']}', style: AppFonts.sans(fontSize: 13, color: AppTheme.danger)),
        const SizedBox(height: 10),
        child,
      ]),
    );
  }

  Widget _kv(String k, String v) => SizedBox(
        width: 180,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(k, style: AppFonts.sans(fontSize: 12, color: AppTheme.muted)),
          Text(v, style: AppFonts.sans(fontWeight: FontWeight.w600)),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    if (d['configured'] != true) return ListView(children: [_notConfigured()]);
    final connected = d['connected'] == true;
    final photos = (((d['photos'] as Map)['items'] as List?) ?? const []).cast<String>();
    final amen = d['amenities'] as Map;
    final matched = ((amen['matched'] as List?) ?? const []).cast<Map>();
    final unmatched = ((amen['unmatched'] as List?) ?? const []).cast<String>();
    final policy = ((d['policy'] as Map)['values'] as Map?) ?? const {};
    final taxes = (((d['taxes'] as Map)['items'] as List?) ?? const []).cast<Map>();
    return RefreshIndicator(
      onRefresh: load,
      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        if (!connected) ...[
          _banner('This is what channels will show once you connect one.'),
          const SizedBox(height: 12),
        ],
        Row(children: [
          Expanded(child: Text('Your listing details come from the property itself. Edit them in Properties, then send them here.', style: AppFonts.sans(color: AppTheme.muted))),
          if (widget.canWrite && connected) ...[
            const SizedBox(width: 12),
            SizedBox(
              width: 200,
              child: ElevatedButton.icon(
                onPressed: _busy != null ? null : () => _push(const ['photos', 'amenities', 'policy', 'taxes']),
                icon: const Icon(Icons.cloud_upload_outlined, size: 18),
                label: Text(_busy == 'all' ? 'Sending…' : 'Send everything'),
              ),
            ),
          ],
        ]),
        const SizedBox(height: 12),
        _section(
          'photos',
          photos.isEmpty
              ? Text('No photos yet. Add some to the property; channels need at least a few.', style: AppFonts.sans(color: AppTheme.muted))
              : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final (i, p) in photos.indexed)
                      Container(
                        width: 120,
                        height: 90,
                        clipBehavior: Clip.antiAlias,
                        decoration: BoxDecoration(borderRadius: BorderRadius.circular(10), border: Border.all(color: i == 0 ? AppTheme.forest : const Color(0xFFDFE3D8), width: i == 0 ? 2 : 1)),
                        child: Image.network(p.startsWith('http') ? p : '${ApiConfig.baseUrl}$p', fit: BoxFit.cover, errorBuilder: (context, error, stack) => const Icon(Icons.image_outlined, color: AppTheme.hint)),
                      ),
                  ]),
                  const SizedBox(height: 6),
                  Text('${photos.length} photo${photos.length == 1 ? '' : 's'}, cover first', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
                ]),
        ),
        _section(
          'amenities',
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (amen['error'] != null) Text("Couldn't load the channel amenity list: ${amen['error']}", style: AppFonts.sans(fontSize: 13, color: AppTheme.danger)),
            if (matched.isEmpty && unmatched.isEmpty) Text('No amenities on this property yet.', style: AppFonts.sans(color: AppTheme.muted)),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final m in matched) Chip(avatar: const Icon(Icons.check, size: 16), label: Text('${m['name']}')),
            ]),
            if (unmatched.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('Channels have no match for: ${unmatched.join(', ')}. Mention these in your description instead.', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted)),
              ),
          ]),
        ),
        _section(
          'policy',
          Wrap(spacing: 12, runSpacing: 12, children: [
            _kv('Check-in / out', '${policy['checkin_time']} / ${policy['checkout_time']}'),
            _kv('Most guests', '${policy['max_count_of_guests']}'),
            _kv('Pets', policy['pets_policy'] == 'allowed' ? 'Allowed' : 'Not allowed'),
            _kv('Smoking', policy['smoking_policy'] == 'allowed' ? 'Allowed' : 'Not allowed'),
            _kv('Children', policy['is_adults_only'] == true ? 'Adults only' : 'Welcome'),
            _kv('Wi-Fi / parking', '${policy['internet_access_type'] == 'wifi' ? 'Free Wi-Fi' : 'No Wi-Fi'} · ${policy['parking_type'] == 'on_site' ? 'Free parking' : 'No parking'}'),
          ]),
        ),
        _section(
          'taxes',
          taxes.isEmpty
              ? Text('No taxes or fees. Channels show your prices as they are.', style: AppFonts.sans(color: AppTheme.muted))
              : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  for (final t in taxes)
                    Text.rich(TextSpan(children: [
                      TextSpan(text: '${t['title']}  ', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                      TextSpan(
                        text: '${t['logic'] == 'percent' ? '${t['rate']}%' : '${money(t['rate'] as num)} ${_taxLogic.firstWhere((l) => l.$1 == t['logic'], orElse: () => ('', '')).$2.toLowerCase()}'} · ${t['is_inclusive'] == true ? 'included in the price' : 'added on top'}',
                        style: AppFonts.sans(color: AppTheme.muted),
                      ),
                    ])),
                ]),
          extra: widget.canWrite ? OutlinedButton.icon(onPressed: _editTaxes, icon: const Icon(Icons.edit_outlined, size: 16), label: const Text('Edit')) : null,
        ),
      ]),
    );
  }
}

// ── Channel check: do channels hold what Bleiben holds? ─────────────────────
class _ChannelCheck extends StatefulWidget {
  const _ChannelCheck({required this.api, required this.property, required this.canWrite});
  final ApiClient api;
  final Map property;
  final bool canWrite;

  @override
  State<_ChannelCheck> createState() => _ChannelCheckState();
}

class _ChannelCheckState extends State<_ChannelCheck> with _Loader {
  String? _busy;
  bool _open = false;

  @override
  Future fetch() => widget.api.get('$_base/reconcile?property_id=${widget.property['id']}');

  Future<void> _run() async {
    setState(() => _busy = 'run');
    try {
      final r = (((await widget.api.post('$_base/reconcile', {'property_id': widget.property['id']})) as Map)['result'] as Map);
      final total = (r['total'] as num?) ?? 0;
      if (mounted) showSnack(context, r['error'] != null ? "Couldn't reach your channels" : total > 0 ? 'Channels differ on ${_nightsText(total)}' : 'Channels match Bleiben');
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  Future<void> _fix() async {
    setState(() => _busy = 'fix');
    try {
      await widget.api.post('$_base/reconcile/fix', {'property_id': widget.property['id']});
      if (mounted) showSnack(context, "Bleiben's values sent again");
      load();
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  String _val(String field, Object? v) {
    if (v == null) return '—';
    if (field == 'rate') return money(num.tryParse('$v') ?? 0);
    if (v is bool) return v ? 'yes' : 'no';
    return '$v';
  }

  @override
  Widget build(BuildContext context) {
    final d = data;
    if (d == null || d['configured'] != true || d['connected'] != true) return const SizedBox.shrink();
    final r = d['result'] as Map?;
    final total = (r?['total'] as num?) ?? 0;
    final fixed = r?['fixed_at'] != null && '${r!['fixed_at']}'.compareTo('${r['checked_at']}') > 0;
    final tone = r == null ? _Tone.idle : r['error'] != null ? _Tone.bad : total > 0 && !fixed ? _Tone.warn : _Tone.ok;
    final text = r == null
        ? 'Not checked yet. It runs every night.'
        : r['error'] != null
            ? 'Last check failed: ${r['error']}'
            : total == 0
                ? 'Channels match Bleiben for the next 12 months · checked ${_ago(r['checked_at'] as String?)}'
                : fixed
                    ? "${_nightsText(total)} were different; Bleiben's values were sent again ${_ago(r['fixed_at'] as String?)}"
                    : 'Channels differ on ${_nightsText(total)} · checked ${_ago(r['checked_at'] as String?)}';
    final color = switch (tone) { _Tone.ok => AppTheme.forest, _Tone.bad => AppTheme.danger, _Tone.warn => AppTheme.warningInk, _ => AppTheme.hint };
    final rooms = ((r?['rooms'] as List?) ?? const []).cast<Map>().where((x) => ((x['mismatched_nights'] as num?) ?? 0) > 0).toList();
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
      decoration: _cardBox().copyWith(border: Border(left: BorderSide(color: color, width: 3))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          Icon(tone == _Tone.ok ? Icons.verified_outlined : tone == _Tone.idle ? Icons.fact_check_outlined : Icons.report_outlined, color: color),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 560),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Channel check', style: AppFonts.sans(fontWeight: FontWeight.w700)),
              Text(text, style: AppFonts.sans(fontSize: 13.5, color: AppTheme.muted)),
            ]),
          ),
          if (total > 0 && !fixed) TextButton(onPressed: () => setState(() => _open = !_open), child: Text(_open ? 'Hide' : 'Details')),
          if (widget.canWrite && total > 0 && !fixed) SizedBox(width: 210, child: ElevatedButton(onPressed: _busy != null ? null : _fix, child: Text(_busy == 'fix' ? 'Sending…' : "Send Bleiben's values"))),
          if (widget.canWrite)
            OutlinedButton.icon(onPressed: _busy != null ? null : _run, icon: const Icon(Icons.fact_check_outlined, size: 18), label: Text(_busy == 'run' ? 'Checking…' : 'Check now')),
        ]),
        if (_open && total > 0 && !fixed)
          for (final x in rooms)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${x['name']} · ${x['mismatched_nights']} nights (${prettyDate(x['from'] as String)} → ${prettyDate(x['to'] as String)}) · ${((x['fields'] as List?) ?? const []).join(', ')}',
                    style: AppFonts.sans(fontWeight: FontWeight.w600, fontSize: 13.5)),
                Text(
                  ((x['examples'] as List?) ?? const [])
                      .cast<Map>()
                      .take(3)
                      .map((e) => '${prettyDate(e['date'] as String)} ${'${e['label']}'.toLowerCase()}: Bleiben ${_val('${e['field']}', e['ours'])}, channel ${_val('${e['field']}', e['theirs'])}')
                      .join(' · '),
                  style: AppFonts.sans(fontSize: 12.5, color: AppTheme.muted),
                ),
              ]),
            ),
      ]),
    );
  }
}

// ── Sync log ────────────────────────────────────────────────────────────────
const _kindLabel = {'availability': 'Availability', 'restrictions': 'Prices', 'both': 'Prices + availability'};
const _eventLabel = {
  'booking': 'Booking update',
  'booking_new': 'New booking',
  'booking_modification': 'Booking changed',
  'booking_cancellation': 'Booking cancelled',
  'booking_unmapped_room': 'Booking for unmatched room',
  'booking_unmapped_rate': 'Booking for unmatched rate',
  'non_acked_booking': 'Booking waiting',
  'sync_error': 'Channel error',
  'sync_warning': 'Channel warning',
  'rate_error': 'Price rejected',
  'message': 'Guest message',
  'ari': 'Inventory change',
};
const _statusLabel = {
  'sent': 'Sent',
  'pending': 'Waiting',
  'sending': 'Sending',
  'failed': 'Failed',
  'skipped': 'Skipped',
  'processed': 'Done',
  'received': 'Received',
  'error': 'Error',
};
_Tone _statusTone(String s) => switch (s) {
      'sent' || 'processed' => _Tone.ok,
      'failed' || 'error' => _Tone.bad,
      'skipped' => _Tone.idle,
      _ => _Tone.warn,
    };

String _range(String from, String to) =>
    from.substring(0, 4) == to.substring(0, 4) ? '${prettyDate(from)} → ${prettyDate(to)}' : '${prettyDate(from, year: true)} → ${prettyDate(to, year: true)}';

class _SyncLog extends StatefulWidget {
  const _SyncLog({super.key, required this.api, required this.canWrite});
  final ApiClient api;
  final bool canWrite;

  @override
  State<_SyncLog> createState() => _SyncLogState();
}

class _SyncLogState extends State<_SyncLog> with _Loader {
  bool _outgoing = true;
  int? _busy;

  @override
  Future fetch() => widget.api.get('$_base/sync-log');

  Future<void> _retry(Map j) async {
    setState(() => _busy = (j['id'] as num).toInt());
    try {
      final r = (await widget.api.post('$_base/outbox/${j['id']}/retry', {}) as Map);
      if (mounted) showSnack(context, r['job']?['status'] == 'sent' ? 'Sent' : 'Still failing — we\'ll keep trying');
    } catch (e) {
      if (mounted) showSnack(context, errorText(e));
    } finally {
      if (mounted) setState(() => _busy = null);
      load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final wait = loadingOrError();
    if (wait != null) return wait;
    final d = data!;
    final jobs = ((d['jobs'] as List?) ?? const []).cast<Map>();
    final events = ((d['events'] as List?) ?? const []).cast<Map>();
    final feed = d['feed'] as Map?;

    Widget row(List<Widget> children) => Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Color(0xFFDFE3D8)))),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: children),
        );

    return RefreshIndicator(
      onRefresh: load,
      child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        if (d['configured'] != true) ...[_notConfigured(), const SizedBox(height: 12)],
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          SegmentedButton<bool>(
            showSelectedIcon: false,
            segments: [
              ButtonSegment(value: true, label: Text('Sent to channels (${jobs.length})')),
              ButtonSegment(value: false, label: Text('From channels (${events.length})')),
            ],
            selected: {_outgoing},
            onSelectionChanged: (s) => setState(() => _outgoing = s.first),
          ),
          Text(
            feed == null ? 'Bookings not checked yet' : 'Bookings checked ${_ago(feed['last_poll_at'] as String?)}${feed['ok'] == false ? ' · ${feed['last_error']}' : ''}',
            style: AppFonts.sans(fontSize: 13, color: AppTheme.muted),
          ),
          IconButton(onPressed: load, tooltip: 'Refresh', icon: const Icon(Icons.refresh)),
        ]),
        const SizedBox(height: 12),
        Container(
          decoration: _cardBox(),
          child: _outgoing
              ? (jobs.isEmpty
                  ? Padding(padding: const EdgeInsets.all(16), child: Text('Nothing sent yet. Changes to prices, blocks and bookings show up here.', style: AppFonts.sans(color: AppTheme.muted)))
                  : Column(children: [
                      for (final j in jobs)
                        row([
                          SizedBox(width: 84, child: Align(alignment: Alignment.centerLeft, child: _pill(_statusTone('${j['status']}'), _statusLabel[j['status']] ?? '${j['status']}'))),
                          Expanded(
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text('${j['property']} · ${j['room']}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                              Text('${j['full_sync'] == true ? 'Full sync' : _kindLabel[j['kind']] ?? j['kind']} · ${_range('${j['from']}', '${j['to']}')} · ${_ago((j['sent_at'] ?? j['updated_at']) as String?)}',
                                  style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
                              if (((j['task_ids'] as List?) ?? const []).isNotEmpty)
                                SelectableText('Task ${((j['task_ids'] as List)).join(', ')}', style: const TextStyle(fontFamily: 'monospace', fontSize: 11.5, color: AppTheme.muted)),
                              if (j['last_error'] != null && j['status'] != 'sent')
                                Text('${j['last_error']}${(j['attempts'] as num? ?? 0) > 0 ? ' · try ${j['attempts']}' : ''}', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.danger)),
                            ]),
                          ),
                          if (widget.canWrite && (j['status'] == 'failed' || (j['status'] == 'pending' && (j['attempts'] as num? ?? 0) > 0)))
                            TextButton(onPressed: _busy == j['id'] ? null : () => _retry(j), child: const Text('Retry')),
                        ]),
                    ]))
              : (events.isEmpty
                  ? Padding(padding: const EdgeInsets.all(16), child: Text('No messages from channels yet. New bookings, changes and channel errors show up here.', style: AppFonts.sans(color: AppTheme.muted)))
                  : Column(children: [
                      for (final e in events)
                        row([
                          SizedBox(width: 84, child: Align(alignment: Alignment.centerLeft, child: _pill(_statusTone('${e['status']}'), _statusLabel[e['status']] ?? '${e['status']}'))),
                          Expanded(
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text(_eventLabel[e['event']] ?? '${e['event']}', style: AppFonts.sans(fontWeight: FontWeight.w600)),
                              Text(_ago(e['received_at'] as String?), style: AppFonts.sans(fontSize: 13, color: AppTheme.muted)),
                              if (e['error'] != null) Text('${e['error']}', style: AppFonts.sans(fontSize: 12.5, color: AppTheme.danger)),
                            ]),
                          ),
                        ]),
                    ])),
        ),
      ]),
    );
  }
}
