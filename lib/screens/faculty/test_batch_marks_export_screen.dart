import 'dart:typed_data';
import 'dart:ui' as ui;
import 'package:cross_file/cross_file.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:image/image.dart' as img;
import 'package:share_plus/share_plus.dart';
import '../../core/api/api_client.dart';
import '../../core/constants/colors.dart';

class TestBatchMarksExportScreen extends StatefulWidget {
  final String adminId;
  const TestBatchMarksExportScreen({super.key, required this.adminId});
  @override
  State<TestBatchMarksExportScreen> createState() => _TestBatchMarksExportScreenState();
}

class _TestBatchMarksExportScreenState extends State<TestBatchMarksExportScreen> {
  final ApiClient _api = ApiClient();
  final GlobalKey _reportKey = GlobalKey();
  List<String> _classes = [], _boards = [];
  List<Map<String, dynamic>> _tests = [], _students = [];
  Map<String, dynamic>? _test;
  String? _className, _board, _subject, _testCode, _error;
  DateTimeRange? _dateRange;
  bool _loading = false, _exporting = false;

  String _dateString(DateTime d) => '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  String _displayDate(DateTime d) => '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}';
  String _value(dynamic v, {String fallback = '-'}) {
    final s = v?.toString().trim() ?? '';
    return s.isEmpty || s.toLowerCase() == 'null' ? fallback : s;
  }

  @override
  void initState() { super.initState(); _loadOptions(); }

  Future<void> _loadOptions() async {
    setState(() { _loading = true; _error = null; _tests = []; _testCode = null; _test = null; _students = []; });
    try {
      final query = <String, dynamic>{
        // The export endpoints verify faculty/admin access using this ID.
        'adminId': widget.adminId,
        if (_className != null) 'class': _className,
        if (_board != null) 'board': _board,
        if (_subject != null) 'subject': _subject,
        if (_dateRange != null) 'fromDate': _dateString(_dateRange!.start),
        if (_dateRange != null) 'toDate': _dateString(_dateRange!.end),
      };
      final response = await _api.get('/test-batch/mark-entry/export-options', queryParameters: query);
      final data = response.data;
      if (data is! Map) throw Exception('Invalid export filter response.');
      if (!mounted) return;
      setState(() {
        _classes = (data['classes'] as List? ?? const []).map((e) => e.toString()).where((e) => e.trim().isNotEmpty).toSet().toList()..sort();
        _boards = (data['boards'] as List? ?? const []).map((e) => e.toString()).where((e) => e.trim().isNotEmpty).toSet().toList()..sort();
        _tests = (data['tests'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
        _loading = false;
      });
    } catch (error) {
      if (mounted) setState(() { _error = _friendlyError(error); _loading = false; });
    }
  }

  String _friendlyError(Object error) {
    if (error is DioException) {
      final data = error.response?.data;
      if (data is Map && data['error'] != null) return data['error'].toString();
      if (error.response?.statusCode == 404) return 'The selected test was not found.';
      if (error.type == DioExceptionType.connectionError || error.type == DioExceptionType.connectionTimeout || error.type == DioExceptionType.receiveTimeout) return 'Could not connect to the server. Check your connection and try again.';
    }
    return error.toString().replaceFirst('Exception: ', '');
  }

  Future<void> _pickDateRange() async {
    final now = DateTime.now(), today = DateTime(now.year, now.month, now.day);
    final picked = await showDateRangePicker(
      context: context,
      initialDateRange: _dateRange ?? DateTimeRange(start: today.subtract(const Duration(days: 6)), end: today),
      firstDate: DateTime(2020), lastDate: DateTime(2100),
      helpText: 'Choose the test date range', saveText: 'Apply range',
    );
    if (picked == null || !mounted) return;
    setState(() => _dateRange = DateTimeRange(
      start: DateTime(picked.start.year, picked.start.month, picked.start.day),
      end: DateTime(picked.end.year, picked.end.month, picked.end.day),
    ));
    await _loadOptions();
  }

  Future<void> _changeClass(String? value) async {
    setState(() => _className = value);
    await _loadOptions();
  }

  Future<void> _changeBoard(String? value) async {
    setState(() => _board = value);
    await _loadOptions();
  }

  Future<void> _changeSubject(String? value) async {
    setState(() {
      _subject = value;
      // Physics has individually selected test dates, not a Maths date range.
      if (value == 'Physics') _dateRange = null;
    });
    await _loadOptions();
  }

  Future<void> _loadTest(String? code) async {
    if (code == null || code.trim().isEmpty) {
      setState(() { _testCode = null; _test = null; _students = []; });
      return;
    }
    setState(() { _testCode = code; _test = null; _students = []; _loading = true; _error = null; });
    try {
      final response = await _api.get(
        '/test-batch/mark-entry/export/${Uri.encodeComponent(code)}',
        queryParameters: {'adminId': widget.adminId},
      );
      final data = response.data;
      if (data is! Map) throw Exception('Invalid marks export response.');
      final test = data['test'] is Map ? Map<String, dynamic>.from(data['test'] as Map) : <String, dynamic>{};
      final rows = data['students'] is List ? (data['students'] as List).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : <Map<String, dynamic>>[];
      if (!mounted) return;
      setState(() { _test = test; _students = rows; _loading = false; });
    } catch (error) {
      if (mounted) setState(() { _error = _friendlyError(error); _loading = false; });
    }
  }

  Future<void> _exportJpg() async {
    if (_students.isEmpty || _exporting) return;
    setState(() { _exporting = true; _error = null; });
    try {
      await WidgetsBinding.instance.endOfFrame;
      final boundary = _reportKey.currentContext?.findRenderObject() as RenderRepaintBoundary?;
      if (boundary == null) throw Exception('The report is not ready to export.');
      final ui.Image rendered = await boundary.toImage(pixelRatio: 2.0);
      final pngData = await rendered.toByteData(format: ui.ImageByteFormat.png);
      rendered.dispose();
      if (pngData == null) throw Exception('Could not render the report image.');
      final decoded = img.decodePng(pngData.buffer.asUint8List());
      if (decoded == null) throw Exception('Could not convert the report to JPG.');
      final jpgBytes = img.encodeJpg(decoded, quality: 94);
      final code = (_testCode ?? 'test').replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
      await SharePlus.instance.share(ShareParams(
        files: [XFile.fromData(Uint8List.fromList(jpgBytes), mimeType: 'image/jpeg', name: 'INTELLEKT_Test_Batch_Marks_${code}.jpg')],
        subject: 'INTELLEKT Test Batch Marks – ${code}',
        text: 'Test Batch marks report for ${code}',
      ));
    } catch (error) {
      if (mounted) setState(() => _error = 'JPG export failed: $error');
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  Color _statusColor(String status) {
    switch (status.toLowerCase()) {
      case 'present': return Colors.green.shade800;
      case 'absent': return Colors.red.shade800;
      case 'lapsed': return Colors.orange.shade900;
      default: return Colors.grey.shade800;
    }
  }

  Widget _filterDropdown(String label, String? value, List<String> values, ValueChanged<String?> onChanged) {
    final unique = values.toSet().toList()..sort();
    return DropdownButtonFormField<String>(
      key: ValueKey('$label-${unique.join('|')}'),
      initialValue: unique.contains(value) ? value : null,
      isExpanded: true,
      decoration: InputDecoration(labelText: label, border: const OutlineInputBorder()),
      items: [
        DropdownMenuItem<String>(value: '', child: Text('All $label')),
        ...unique.map((item) => DropdownMenuItem<String>(value: item, child: Text(item))),
      ],
      onChanged: (next) => onChanged(next == null || next.isEmpty ? null : next),
    );
  }

  Widget _filtersCard() {
    final codes = _tests.map((t) => _value(t['test_code'], fallback: '')).where((s) => s.isNotEmpty).toSet().toList()..sort();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('Filter marks report', style: TextStyle(color: AppColors.primary, fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 12),
          _filterDropdown('Class', _className, _classes, _changeClass),
          const SizedBox(height: 10),
          _filterDropdown('Board', _board, _boards, _changeBoard),
          const SizedBox(height: 10),
          DropdownButtonFormField<String>(
            key: ValueKey('subject-${_subject ?? 'all'}'),
            initialValue: _subject ?? '',
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Subject', border: OutlineInputBorder()),
            items: const [
              DropdownMenuItem(value: '', child: Text('All Subjects')),
              DropdownMenuItem(value: 'Mathematics', child: Text('Mathematics')),
              DropdownMenuItem(value: 'Physics', child: Text('Physics')),
            ],
            onChanged: (v) => _changeSubject(v == null || v.isEmpty ? null : v),
          ),
          if (_subject != 'Physics') ...[
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: _loading ? null : _pickDateRange,
              icon: const Icon(Icons.date_range_outlined),
              label: Text(_dateRange == null ? 'Select Maths test date range / week' : '${_displayDate(_dateRange!.start)} – ${_displayDate(_dateRange!.end)}'),
            ),
            if (_dateRange != null)
              Align(alignment: Alignment.centerRight, child: TextButton.icon(
                onPressed: _loading ? null : () { setState(() => _dateRange = null); _loadOptions(); },
                icon: const Icon(Icons.clear), label: const Text('Clear date range'),
              )),
          ],
          const SizedBox(height: 10),
          DropdownButtonFormField<String>(
            key: ValueKey('test-code-${codes.join('|')}'),
            initialValue: codes.contains(_testCode) ? _testCode : null,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Test Code', border: OutlineInputBorder()),
            items: codes.map((code) => DropdownMenuItem<String>(value: code, child: Text(code, overflow: TextOverflow.ellipsis))).toList(),
            onChanged: _loading ? null : _loadTest,
          ),
          if (_tests.isEmpty && !_loading)
            const Padding(padding: EdgeInsets.only(top: 8), child: Text('No test codes match these filters and dates.', style: TextStyle(color: AppColors.textSecondary))),
        ]),
      ),
    );
  }

  Widget _cell(String text, {bool header = false, Color? color}) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 9),
    decoration: BoxDecoration(
      color: header ? const Color(0xFF000351) : Colors.white,
      border: Border.all(color: const Color(0xFFD5D8E5), width: 0.6),
    ),
    child: Text(text, style: TextStyle(
      color: header ? Colors.white : (color ?? const Color(0xFF20233A)),
      fontSize: header ? 11 : 10,
      fontWeight: header ? FontWeight.w800 : FontWeight.w500,
    )),
  );

  Widget _reportImage() {
    final test = _test ?? {};
    final rows = <TableRow>[
      TableRow(children: [
        _cell('S. No.', header: true), _cell('Student Name', header: true),
        _cell('Roll Number', header: true), _cell('Marks', header: true),
        _cell('Maximum', header: true), _cell('Status', header: true),
      ]),
    ];
    for (var i = 0; i < _students.length; i++) {
      final s = _students[i], status = _value(s['export_status'], fallback: 'Lapsed');
      rows.add(TableRow(children: [
        _cell('${i + 1}'), _cell(_value(s['name'])), _cell(_value(s['roll_no'])),
        _cell(_value(s['marks_obtained'])),
        _cell(_value(s['recorded_total_marks'], fallback: _value(test['total_marks']))),
        _cell(status, color: _statusColor(status)),
      ]));
    }
    final present = _students.where((s) => _value(s['export_status']) == 'Present').length;
    final absent = _students.where((s) => _value(s['export_status']) == 'Absent').length;
    final lapsed = _students.where((s) => _value(s['export_status']) == 'Lapsed').length;
    final notRegistered = _students.where((s) => _value(s['export_status']) == 'Not Registered').length;
    return RepaintBoundary(
      key: _reportKey,
      child: Container(
        width: 1050, padding: const EdgeInsets.all(24), color: Colors.white,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text('INTELLEKT ACADEMY', style: TextStyle(color: Color(0xFF000351), fontSize: 25, fontWeight: FontWeight.w900)),
          const SizedBox(height: 4),
          const Text('TEST BATCH – MARKS REPORT', style: TextStyle(color: Color(0xFF20233A), fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 14),
          Wrap(spacing: 26, runSpacing: 8, children: [
            Text('Test Code: ${_value(test['test_code'])}'),
            Text('Subject: ${_value(test['subject_name'])}'),
            Text('Class: ${_value(test['class'])}'),
            Text('Board: ${_value(test['board'])}'),
            Text('Test Date: ${_value(test['test_date'])}'),
            Text('Maximum Marks: ${_value(test['total_marks'])}'),
          ]),
          const SizedBox(height: 18),
          Table(columnWidths: const {
            0: FixedColumnWidth(65), 1: FlexColumnWidth(2.4), 2: FlexColumnWidth(1.5),
            3: FlexColumnWidth(1), 4: FlexColumnWidth(1), 5: FlexColumnWidth(1.4),
          }, children: rows),
          const SizedBox(height: 16),
          Text('Total students: ${_students.length}     Present: $present     Absent: $absent     Lapsed: $lapsed     Not Registered: $notRegistered',
            style: const TextStyle(color: Color(0xFF000351), fontWeight: FontWeight.w800, fontSize: 13)),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: AppColors.background,
    appBar: AppBar(title: const Text('Export Marks as JPG'), foregroundColor: AppColors.primary, backgroundColor: AppColors.surface),
    body: ListView(padding: const EdgeInsets.all(16), children: [
      _filtersCard(),
      if (_loading) const Padding(padding: EdgeInsets.all(18), child: Center(child: CircularProgressIndicator())),
      if (_error != null) Card(child: Padding(padding: const EdgeInsets.all(12), child: Text(_error!, style: TextStyle(color: Colors.red.shade800)))),
      if (_test != null && !_loading) ...[
        const SizedBox(height: 12),
        Row(children: [
          Expanded(child: Text('Report preview (${_students.length} students)', style: const TextStyle(color: AppColors.primary, fontSize: 17, fontWeight: FontWeight.w800))),
          FilledButton.icon(
            onPressed: _exporting || _students.isEmpty ? null : _exportJpg,
            icon: _exporting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.image_outlined),
            label: Text(_exporting ? 'Preparing...' : 'Export JPG'),
          ),
        ]),
        const SizedBox(height: 8),
        const Text('Swipe horizontally to view the complete report. Export creates a JPG image that can be saved or shared.', style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
        const SizedBox(height: 8),
        SingleChildScrollView(scrollDirection: Axis.horizontal, child: _reportImage()),
      ],
    ]),
  );
}
