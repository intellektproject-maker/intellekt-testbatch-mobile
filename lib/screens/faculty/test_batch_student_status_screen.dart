import 'dart:typed_data';

import 'package:cross_file/cross_file.dart';
import 'package:excel/excel.dart' as xls;
import 'package:flutter/material.dart';
import 'package:pdf/pdf.dart' as pdf;
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/constants/colors.dart';
import '../../services/test_batch/test_batch_student_status_service.dart';

class TestBatchStudentStatusScreen extends StatefulWidget {
  final String adminId;
  final String? initialCategory;
  final bool detailOnly;
  const TestBatchStudentStatusScreen({
    super.key,
    required this.adminId,
    this.initialCategory,
    this.detailOnly = false,
  });

  @override
  State<TestBatchStudentStatusScreen> createState() => _TestBatchStudentStatusScreenState();
}

class _TestBatchStudentStatusScreenState extends State<TestBatchStudentStatusScreen> {
  final TestBatchStudentStatusService _service = TestBatchStudentStatusService();

  static const _categories = ['Registered', 'Completed', 'Lapsed'];
  String? _category, _className, _board, _seriesId, _testCode, _writingDate;
  List<String> _classes = [], _boards = [];
  List<Map<String, dynamic>> _series = [], _tests = [], _students = [], _allStudents = [];
  bool _loading = true, _studentsLoading = false;
  int _filterRequestId = 0;
  String? _error;

  @override
  void initState() {
    super.initState();
    _category = widget.initialCategory;
    _loadFilters();
  }

  Future<void> _loadFilters() async {
    final requestId = ++_filterRequestId;
    setState(() { _loading = true; _error = null; });
    try {
      final result = await _service.fetch(
        adminId: widget.adminId, category: _category, className: _className,
        board: _board, seriesId: _seriesId,
      );
      if (!mounted || requestId != _filterRequestId) return;
      _applyFilters(result['filters']);
      _allStudents = List<Map<String, dynamic>>.from(result['students'] ?? []);
      if (!_writingDateOptions().contains(_writingDate)) _writingDate = null;
      _students = _filterStudentsByWritingDate();
      // The available test list may change whenever Class, Board or Series
      // changes. Never keep a test code from an older filter set.
      final availableCodes = _tests
          .map((e) => e['test_code']?.toString().trim().toUpperCase() ?? '')
          .where((e) => e.isNotEmpty)
          .toSet();
      if (_testCode != null &&
          !availableCodes.contains(_testCode!.trim().toUpperCase())) {
        _testCode = null;
        _allStudents = [];
        _students = [];
      }
      setState(() => _loading = false);
    } catch (e) {
      if (!mounted || requestId != _filterRequestId) return;
      setState(() {
        _error = e.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  void _applyFilters(dynamic raw) {
    if (raw is! Map) return;
    final classes = raw['classes'];
    final boards = raw['boards'];
    final series = raw['series'];
    final tests = raw['tests'];
    _classes = classes is List
        ? classes
            .map((e) => e.toString().trim())
            .where((e) => e.isNotEmpty)
            .toSet()
            .toList()
        : [];
    _boards = boards is List
        ? boards
            .map((e) => e.toString().trim())
            .where((e) => e.isNotEmpty)
            .toSet()
            .toList()
        : [];
    _series = series is List ? series.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : [];
    _tests = tests is List ? tests.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : [];
  }

  String? _dateOnly(dynamic value) {
    final raw = value?.toString().trim() ?? '';
    if (raw.isEmpty || raw == '-') return null;
    final date = raw.split('T').first.split(' ').first;
    return RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(date) ? date : null;
  }

  List<String> _writingDateOptions() {
    final dates = _allStudents
        .map((student) => _dateOnly(student['registered_writing_date']))
        .whereType<String>()
        .toSet()
        .toList()
      ..sort();
    return dates;
  }

  List<Map<String, dynamic>> _filterStudentsByWritingDate() {
    if (_writingDate == null || _writingDate!.isEmpty) {
      return List<Map<String, dynamic>>.from(_allStudents);
    }
    return _allStudents.where((student) =>
      _dateOnly(student['registered_writing_date']) == _writingDate
    ).toList();
  }

  void _changeWritingDate(String? value) {
    setState(() {
      _writingDate = value;
      _students = _filterStudentsByWritingDate();
    });
  }

  Future<void> _selectCategory(String value) async {
    setState(() { _category = value; _testCode = null; _writingDate = null; _allStudents = []; _students = []; });
    await _loadFilters();
  }

  Future<void> _changeClass(String? value) async {
    setState(() { _className = value; _testCode = null; _students = []; });
    await _loadFilters();
  }

  Future<void> _changeBoard(String? value) async {
    setState(() { _board = value; _testCode = null; _students = []; });
    await _loadFilters();
  }

  Future<void> _changeSeries(String? value) async {
    setState(() { _seriesId = value; _testCode = null; _students = []; });
    await _loadFilters();
  }

  Future<void> _loadStudents(String? value) async {
    setState(() { _testCode = value; _students = []; });
    if (value == null || _category == null) return;

    setState(() { _studentsLoading = true; _error = null; });
    try {
      final result = await _service.fetch(
        adminId: widget.adminId, category: _category, className: _className,
        board: _board, seriesId: _seriesId, testCode: value,
      );
      if (!mounted) return;
      _applyFilters(result['filters']);
      setState(() {
        _allStudents = List<Map<String, dynamic>>.from(result['students'] ?? []);
        if (!_writingDateOptions().contains(_writingDate)) _writingDate = null;
        _students = _filterStudentsByWritingDate();
        _studentsLoading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() { _error = e.toString().replaceFirst('Exception: ', ''); _studentsLoading = false; });
    }
  }

  String _value(Map<String, dynamic> item, String key) {
    final value = item[key]?.toString().trim() ?? '';
    return value.isEmpty ? '-' : value;
  }

  Color get _statusColor {
    if (_category == 'Completed') return Colors.green;
    if (_category == 'Lapsed') return Colors.red;
    if (_category == 'Registered') return Colors.blue;
    return Colors.orange.shade800;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        foregroundColor: AppColors.primary,
        elevation: 0,
        title: const Text('Test Batch Student Status',
          style: TextStyle(color: AppColors.primary, fontWeight: FontWeight.w800)),
      ),
      body: RefreshIndicator(
        color: AppColors.primary,
        onRefresh: _loadFilters,
        child: _loading
            ? const Center(child: CircularProgressIndicator(color: AppColors.primary))
            : ListView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 30),
                children: [
                  if (!widget.detailOnly) ...[
                    const Text('Registration Status',
                      style: TextStyle(color: AppColors.primary, fontSize: 21, fontWeight: FontWeight.w800)),
                    const SizedBox(height: 12),
                    ..._categories.map(_categoryCard),
                  ],
                  if (_category != null) ...[
                    const SizedBox(height: 14),
                    _filterCard(),
                  ],
                  if (_category != null) ...[
                    const SizedBox(height: 14),
                    _results(),
                  ],
                ],
              ),
      ),
    );
  }

  Widget _categoryCard(String category) {
    final selected = _category == category;
    final icon = category == 'Yet to Register'
        ? Icons.app_registration_outlined
        : category == 'Registered'
            ? Icons.event_available_outlined
            : category == 'Completed'
                ? Icons.task_alt_outlined
                : Icons.event_busy_outlined;

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      decoration: BoxDecoration(
        color: selected ? AppColors.primary.withValues(alpha: 0.06) : AppColors.surface,
        borderRadius: BorderRadius.circular(15),
        border: Border.all(color: selected ? AppColors.primary : AppColors.border),
        boxShadow: const [BoxShadow(blurRadius: 7, offset: Offset(0, 3), color: Color(0x14000000))],
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(15),
        onTap: () {
          Navigator.of(context).push(
            MaterialPageRoute(
              builder: (_) => TestBatchStudentStatusScreen(
                adminId: widget.adminId,
                initialCategory: category,
                detailOnly: true,
              ),
            ),
          );
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
          child: Row(children: [
            Container(width: 46, height: 46,
              decoration: BoxDecoration(color: AppColors.primary.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(13)),
              child: Icon(icon, color: AppColors.primary)),
            const SizedBox(width: 14),
            Expanded(child: Text(category,
              style: const TextStyle(color: AppColors.primary, fontSize: 15, fontWeight: FontWeight.w800))),
            Icon(selected ? Icons.keyboard_arrow_up_rounded : Icons.chevron_right_rounded,
              color: AppColors.primary, size: 30),
          ]),
        ),
      ),
    );
  }

  Widget _filterCard() {
    final seriesById = <String, Map<String, dynamic>>{};
    for (final item in _series) {
      final id = item['id']?.toString().trim() ?? '';
      if (id.isNotEmpty) seriesById.putIfAbsent(id, () => item);
    }

    final testsByCode = <String, Map<String, dynamic>>{};
    for (final item in _tests) {
      final code = item['test_code']?.toString().trim() ?? '';
      if (code.isNotEmpty) {
        testsByCode.putIfAbsent(code.toUpperCase(), () => item);
      }
    }

    final seriesIds = seriesById.keys.toList();
    final testItems = testsByCode.values.toList();

    // Never use the test code itself as the DropdownButton value. The backend
    // can contain duplicate/variant rows for a code while filters are changing.
    // An index is guaranteed to be unique for every rendered menu item.
    final testMenuItems = <DropdownMenuItem<int>>[];
    for (var index = 0; index < testItems.length; index++) {
      final test = testItems[index];
      final code = test['test_code']?.toString().trim() ?? '';
      final subject = test['subject_name']?.toString().trim() ?? '';
      testMenuItems.add(
        DropdownMenuItem<int>(
          value: index,
          child: Text(
            subject.isEmpty ? code : '$code — $subject',
            overflow: TextOverflow.ellipsis,
          ),
        ),
      );
    }

    final selectedTestCode = _testCode?.trim().toUpperCase();
    int? safeTestIndex;
    if (selectedTestCode != null && selectedTestCode.isNotEmpty) {
      for (var index = 0; index < testItems.length; index++) {
        final code =
            testItems[index]['test_code']?.toString().trim().toUpperCase() ?? '';
        if (code == selectedTestCode) {
          safeTestIndex = index;
          break;
        }
      }
    }

    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(13),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(_category!,
              style: TextStyle(
                  color: _statusColor,
                  fontSize: 16,
                  fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          _dropdown('Select Class', _className, _classes, _changeClass),
          const SizedBox(height: 6),
          _dropdown('Select Board', _board, _boards, _changeBoard),
          const SizedBox(height: 6),

          DropdownButtonFormField<String>(
            key: ValueKey('writing-date-menu-${_writingDateOptions().join('|')}'),
            initialValue: _writingDateOptions().contains(_writingDate) ? _writingDate : null,
            isExpanded: true,
            decoration: const InputDecoration(
              labelText: 'Filter by Writing Date',
              border: OutlineInputBorder(),
              prefixIcon: Icon(Icons.calendar_today_outlined),
            ),
            items: [
              const DropdownMenuItem<String>(value: '', child: Text('All Writing Dates')),
              ..._writingDateOptions().map((date) => DropdownMenuItem<String>(value: date, child: Text(date))),
            ],
            onChanged: (value) => _changeWritingDate(value == null || value.isEmpty ? null : value),
          ),
          const SizedBox(height: 6),
          DropdownButtonFormField<int>(
            // Reset the FormField's internal selection whenever its menu
            // changes. initialValue alone does not reset retained FormField
            // state when filters replace the available test-code items.
            key: ValueKey(
              'test-code-menu-${testItems.map((e) => e['test_code']?.toString().trim().toUpperCase() ?? '').join('|')}',
            ),
            initialValue: safeTestIndex,
            isExpanded: true,
            decoration: const InputDecoration(
                labelText: 'Select Test Code',
                border: OutlineInputBorder()),
            items: testMenuItems,
            onChanged: (index) {
              if (index == null || index < 0 || index >= testItems.length) {
                return;
              }
              final code = testItems[index]['test_code']?.toString().trim() ?? '';
              _loadStudents(code);
            },
          ),
        ],
      ),
    );
  }

  Widget _dropdown(
    String label,
    String? value,
    List<String> values,
    ValueChanged<String?> onChanged,
  ) {
    final uniqueValues = <String>[];
    final seen = <String>{};
    for (final item in values) {
      final normalized = item.trim();
      if (normalized.isNotEmpty && seen.add(normalized)) {
        uniqueValues.add(normalized);
      }
    }

    return DropdownButtonFormField<String>(
      key: ValueKey('${label}-menu-${uniqueValues.join('|')}'),
      initialValue: uniqueValues.contains(value?.trim()) ? value!.trim() : null,
      isExpanded: true,
      decoration: InputDecoration(
        labelText: label,
        border: const OutlineInputBorder(),
      ),
      items: uniqueValues
          .map((e) => DropdownMenuItem<String>(value: e, child: Text(e)))
          .toList(),
      onChanged: onChanged,
    );
  }

  String _exportStatus(Map<String, dynamic> student) {
    final attendance = student['attendance_status']?.toString().trim().toLowerCase() ?? '';
    if (attendance == 'present') return 'Present';
    if (attendance == 'absent') return 'Absent';
    if (_category == 'Registered') return 'Registered';
    if (_category == 'Lapsed') return 'Lapsed';
    if (_category == 'Completed') return 'Completed';
    return 'Not recorded';
  }

  List<String> _exportRow(Map<String, dynamic> student) => [
    _value(student, 'name'),
    _value(student, 'roll_no'),
    _value(student, 'class'),
    _value(student, 'board'),
    _value(student, 'test_code'),
    _value(student, 'subject_name'),
    _value(student, 'marks_obtained'),
    _value(student, 'total_marks'),
    _exportStatus(student),
  ];

  String get _exportFileBase {
    final code = (_testCode ?? 'all-tests').replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '_');
    final category = (_category ?? 'student-status').toLowerCase().replaceAll(' ', '-');
    return 'test-batch-$category-$code';
  }

  Future<void> _exportPdf() async {
    try {
      final document = pw.Document();
      final rows = _students.map(_exportRow).toList();
      document.addPage(
        pw.MultiPage(
          pageFormat: pdf.PdfPageFormat.a4.landscape,
          margin: const pw.EdgeInsets.all(24),
          build: (context) => [
            pw.Text('INTELLEKT ACADEMY',
                style: pw.TextStyle(fontSize: 18, fontWeight: pw.FontWeight.bold)),
            pw.SizedBox(height: 4),
            pw.Text('Test Batch Student Report',
                style: const pw.TextStyle(fontSize: 14)),
            pw.SizedBox(height: 6),
            pw.Text('Status: ${_category ?? 'All'}   |   Class: ${_className ?? 'All'}   |   Board: ${_board ?? 'All'}'),
            pw.Text('Test Code: ${_testCode ?? 'All'}   |   Writing Date: ${_writingDate ?? 'All'}'),
            pw.SizedBox(height: 14),
            pw.Table.fromTextArray(
              headers: const ['Student Name', 'Roll No', 'Class', 'Board', 'Test Code', 'Subject', 'Marks', 'Total', 'Status'],
              data: rows,
              headerStyle: pw.TextStyle(fontWeight: pw.FontWeight.bold, color: pdf.PdfColors.white, fontSize: 8),
              headerDecoration: const pw.BoxDecoration(color: pdf.PdfColor.fromInt(0xFF000351)),
              cellStyle: const pw.TextStyle(fontSize: 7),
              cellAlignment: pw.Alignment.centerLeft,
              cellPadding: const pw.EdgeInsets.all(5),
              border: pw.TableBorder.all(color: pdf.PdfColors.grey400, width: 0.5),
            ),
            pw.SizedBox(height: 10),
            pw.Text('Total students: ${_students.length}', style: pw.TextStyle(fontWeight: pw.FontWeight.bold)),
          ],
        ),
      );
      await Printing.sharePdf(bytes: await document.save(), filename: '$_exportFileBase.pdf');
    } catch (error) {
      if (mounted) _showExportError(error);
    }
  }

  Future<void> _exportExcel() async {
    try {
      final workbook = xls.Excel.createExcel();
      final sheet = workbook['Student Report'];
      final headers = ['Student Name', 'Roll No', 'Class', 'Board', 'Test Code', 'Subject', 'Marks Obtained', 'Total Marks', 'Attendance / Registration Status'];
      sheet.appendRow(headers.map((value) => xls.TextCellValue(value)).toList());
      for (final student in _students) {
        sheet.appendRow(_exportRow(student).map((value) => xls.TextCellValue(value)).toList());
      }
      final bytes = workbook.encode();
      if (bytes == null) throw Exception('Could not create the Excel report.');
      await SharePlus.instance.share(ShareParams(
        files: [
          XFile.fromData(
            Uint8List.fromList(bytes),
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            name: '$_exportFileBase.xlsx',
          ),
        ],
        subject: 'INTELLEKT Test Batch Student Report',
        text: 'Filtered Test Batch student report',
      ));
    } catch (error) {
      if (mounted) _showExportError(error);
    }
  }

  void _showExportError(Object error) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('Export failed: $error')),
    );
  }

  Widget _exportMenu() {
    return PopupMenuButton<String>(
      tooltip: 'Export student report',
      onSelected: (value) {
        if (value == 'pdf') _exportPdf();
        if (value == 'excel') _exportExcel();
      },
      itemBuilder: (context) => const [
        PopupMenuItem(value: 'pdf', child: ListTile(leading: Icon(Icons.picture_as_pdf_outlined), title: Text('Export PDF'), contentPadding: EdgeInsets.zero)),
        PopupMenuItem(value: 'excel', child: ListTile(leading: Icon(Icons.table_view_outlined), title: Text('Export Excel'), contentPadding: EdgeInsets.zero)),
      ],
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
        decoration: BoxDecoration(
          color: AppColors.primary,
          borderRadius: BorderRadius.circular(10),
        ),
        child: const Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.file_download_outlined, color: Colors.white, size: 18),
          SizedBox(width: 6),
          Text('Export', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
        ]),
      ),
    );
  }

  Widget _results() {
    if (_studentsLoading) {
      return const Padding(padding: EdgeInsets.all(30),
        child: Center(child: CircularProgressIndicator(color: AppColors.primary)));
    }
    if (_error != null) {
      return Container(padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(15)),
        child: Text(_error!, textAlign: TextAlign.center));
    }
    if (_students.isEmpty) {
      return Container(padding: const EdgeInsets.all(28),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(15), border: Border.all(color: AppColors.border)),
        child: const Column(children: [
          Icon(Icons.person_search_outlined, size: 44, color: AppColors.primary),
          SizedBox(height: 10),
          Text('No students found for the selected filters.', textAlign: TextAlign.center,
            style: TextStyle(fontWeight: FontWeight.w700)),
        ]));
    }

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const SizedBox(height: 10),
      Row(
        children: [
          Expanded(
            child: Text('Students (' + _students.length.toString() + ')',
              style: const TextStyle(color: AppColors.primary, fontSize: 20, fontWeight: FontWeight.w800)),
          ),
          _exportMenu(),
        ],
      ),
      const SizedBox(height: 10),
      ..._students.map(_studentCard),
    ]);
  }

  Widget _studentCard(Map<String, dynamic> student) {
    final statusLabel = _category == 'Completed'
        ? 'Present'
        : _category == 'Lapsed'
            ? 'Absent'
            : _category ?? '-';

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(13),
        border: Border.all(color: AppColors.border),
        boxShadow: const [
          BoxShadow(
            blurRadius: 6,
            offset: Offset(0, 2),
            color: Color(0x12000000),
          ),
        ],
      ),
      child: ExpansionTile(
        tilePadding: const EdgeInsets.symmetric(horizontal: 13, vertical: 2),
        childrenPadding: const EdgeInsets.fromLTRB(13, 0, 13, 12),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(13),
        ),
        collapsedShape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(13),
        ),
        iconColor: AppColors.primary,
        collapsedIconColor: AppColors.primary,
        title: Text(
          _value(student, 'name'),
          style: const TextStyle(
            color: AppColors.primary,
            fontSize: 15,
            fontWeight: FontWeight.w800,
          ),
        ),
        trailing: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: _statusColor.withValues(alpha: 0.10),
                borderRadius: BorderRadius.circular(18),
              ),
              child: Text(
                statusLabel,
                style: TextStyle(
                  color: _statusColor,
                  fontSize: 10,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            const SizedBox(width: 4),
            const Icon(Icons.keyboard_arrow_down_rounded),
          ],
        ),
        children: [
          Align(
            alignment: Alignment.centerLeft,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Roll No: ' + _value(student, 'roll_no'),
                    style: const TextStyle(fontSize: 13)),
                Text('Class: ' + _value(student, 'class'),
                    style: const TextStyle(fontSize: 13)),
                Text('Board: ' + _value(student, 'board'),
                    style: const TextStyle(fontSize: 13)),
                Text('Test Code: ' + _value(student, 'test_code'),
                    style: const TextStyle(fontSize: 13)),
                Text('Subject: ' + _value(student, 'subject_name'),
                    style: const TextStyle(fontSize: 13)),
                const SizedBox(height: 2),
                Text(
                  'Registered Writing Date: ' + _value(student, 'registered_writing_date'),
                  style: const TextStyle(fontSize: 13),
                ),
                Text(
                  'Attendance: ' +
                      ((student['attendance_status']?.toString().trim().isNotEmpty ?? false)
                          ? student['attendance_status'].toString()
                          : 'Not recorded'),
                  style: const TextStyle(fontSize: 13),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
