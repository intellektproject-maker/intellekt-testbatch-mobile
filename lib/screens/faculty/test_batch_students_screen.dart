import 'dart:convert';

import 'package:flutter/material.dart';

import '../../core/api/api_client.dart';
import '../../core/constants/colors.dart';

/// Read-only directory of existing IA students for Test Batch.
class TestBatchStudentsScreen extends StatefulWidget {
  final String adminId;
  const TestBatchStudentsScreen({super.key, required this.adminId});

  @override
  State<TestBatchStudentsScreen> createState() => _TestBatchStudentsScreenState();
}

class _TestBatchStudentsScreenState extends State<TestBatchStudentsScreen> {
  final ApiClient _api = ApiClient();
  final TextEditingController _search = TextEditingController();
  List<Map<String, dynamic>> _students = [];
  bool _loading = true;
  String? _error;
  String? _selectedClass;
  String? _selectedBoard;
  String? _selectedSubject;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final response = await _api.get(
        '/test-batch/students-view',
        queryParameters: {
          if (_search.text.trim().isNotEmpty) 'search': _search.text.trim(),
        },
      );
      dynamic data = response.data;

      // Dio normally decodes application/json automatically. Some deployments
      // or proxies may return the JSON body as a String, so decode that safely.
      if (data is String) {
        try {
          data = jsonDecode(data);
        } on FormatException {
          throw const FormatException('The students API returned invalid JSON.');
        }
      }

      // Accept { students: [...] }, a direct [...] response, or a nested
      // { data: { students: [...] } } wrapper.
      dynamic raw;
      if (data is List) {
        raw = data;
      } else if (data is Map) {
        raw = data['students'];
        if (raw == null && data['data'] is Map) {
          raw = (data['data'] as Map)['students'];
        }
        if (raw == null && data['data'] is List) {
          raw = data['data'];
        }
      }

      if (raw is! List) {
        throw FormatException(
          'Unexpected students API response type: ${data.runtimeType}.',
        );
      }

      final rows = raw
          .whereType<Map>()
          .map((row) => Map<String, dynamic>.from(row))
          .where((row) => (row['roll_no'] ?? '').toString().trim().isNotEmpty)
          .toList();

      debugPrint('IA Students: received ${rows.length} student records');
      if (!mounted) return;
      setState(() {
        _students = rows;
        _loading = false;
        if (_selectedClass != null &&
            !_classOptions.contains(_selectedClass)) _selectedClass = null;
        if (_selectedBoard != null &&
            !_boardOptions.contains(_selectedBoard)) _selectedBoard = null;
        if (_selectedSubject != null &&
            !_subjectOptions.contains(_selectedSubject)) _selectedSubject = null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  String _value(Map<String, dynamic> student, String key) {
    final value = student[key]?.toString().trim() ?? '';
    return value.isEmpty || value == 'null' ? 'Not available' : value;
  }

  List<String> get _classOptions => _students
      .map((s) => (s['class'] ?? '').toString().trim())
      .where((v) => v.isNotEmpty)
      .toSet()
      .toList()
    ..sort((a, b) => a.compareTo(b));

  List<String> get _boardOptions => _students
      .map((s) => (s['board'] ?? '').toString().trim())
      .where((v) => v.isNotEmpty)
      .toSet()
      .toList()
    ..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));

  List<String> _subjectsFor(Map<String, dynamic> student) =>
      (student['subjects'] ?? '')
          .toString()
          .split(',')
          .map((value) => value.trim())
          .where((value) => value.isNotEmpty && value.toLowerCase() != 'not available')
          .toList();

  List<String> get _subjectOptions => _students
      .expand(_subjectsFor)
      .toSet()
      .toList()
    ..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));

  List<Map<String, dynamic>> get _filteredStudents => _students.where((student) {
        final className = (student['class'] ?? '').toString().trim();
        final board = (student['board'] ?? '').toString().trim();
        final subjects = _subjectsFor(student);
        return (_selectedClass == null || className == _selectedClass) &&
            (_selectedBoard == null || board == _selectedBoard) &&
            (_selectedSubject == null || subjects.any((subject) =>
                subject.toLowerCase() == _selectedSubject!.toLowerCase()));
      }).toList();

  Widget _filterDropdown({
    required String label,
    required String? value,
    required List<String> options,
    required ValueChanged<String?> onChanged,
  }) {
    return DropdownButtonFormField<String>(
        value: value,
        isExpanded: true,
        decoration: InputDecoration(
          labelText: label,
          filled: true,
          fillColor: AppColors.surface,
          contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: BorderSide.none,
          ),
        ),
        items: [
          DropdownMenuItem<String>(
            value: null,
            child: Text('All $label'),
          ),
          ...options.map((option) => DropdownMenuItem<String>(
                value: option,
                child: Text(option, overflow: TextOverflow.ellipsis),
              )),
        ],
        onChanged: onChanged,
      );
  }

  @override
  Widget build(BuildContext context) {
    final visibleStudents = _filteredStudents;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('IA Students'),
        foregroundColor: AppColors.primary,
        backgroundColor: AppColors.surface,
        actions: [
          IconButton(
            tooltip: 'Refresh students',
            onPressed: _load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
            child: TextField(
              controller: _search,
              textInputAction: TextInputAction.search,
              onSubmitted: (_) => _load(),
              decoration: InputDecoration(
                hintText: 'Search name or roll number',
                prefixIcon: const Icon(Icons.search),
                suffixIcon: IconButton(
                  tooltip: 'Search',
                  onPressed: _load,
                  icon: const Icon(Icons.arrow_forward),
                ),
                filled: true,
                fillColor: AppColors.surface,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(14),
                  borderSide: BorderSide.none,
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Row(
              children: [
                Expanded(
                  child: _filterDropdown(
                  label: 'Class',
                  value: _selectedClass,
                  options: _classOptions,
                  onChanged: (value) => setState(() => _selectedClass = value),
                )),
                const SizedBox(width: 10),
                Expanded(
                  child: _filterDropdown(
                  label: 'Board',
                  value: _selectedBoard,
                  options: _boardOptions,
                  onChanged: (value) => setState(() => _selectedBoard = value),
                )),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: _filterDropdown(
              label: 'Subject',
              value: _selectedSubject,
              options: _subjectOptions,
              onChanged: (value) => setState(() => _selectedSubject = value),
            ),
          ),
          if (_selectedClass != null ||
              _selectedBoard != null ||
              _selectedSubject != null)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: () => setState(() {
                  _selectedClass = null;
                  _selectedBoard = null;
                  _selectedSubject = null;
                }),
                child: const Text('Clear filters'),
              ),
            ),
          if (!_loading && _error == null)
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 4, 18, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  '${visibleStudents.length} students',
                  style: TextStyle(
                    color: AppColors.primary.withValues(alpha: 0.72),
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? _StatusView(
                        icon: Icons.cloud_off_outlined,
                        title: 'Unable to load students',
                        message: _error!,
                        onRetry: _load,
                      )
                    : visibleStudents.isEmpty
                        ? const _StatusView(
                            icon: Icons.people_outline,
                            title: 'No students found',
                            message: 'Try another search or change the class/board filters.',
                          )
                        : RefreshIndicator(
                            onRefresh: _load,
                            child: ListView.separated(
                              padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                              itemCount: visibleStudents.length,
                              separatorBuilder: (_, __) => const SizedBox(height: 10),
                              itemBuilder: (context, index) {
                                final student = visibleStudents[index];
                                final subjects = _value(student, 'subjects');
                                return Card(
                                  elevation: 1,
                                  color: AppColors.surface,
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(14),
                                  ),
                                  child: Padding(
                                    padding: const EdgeInsets.all(14),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          _value(student, 'name'),
                                          style: const TextStyle(
                                            fontSize: 16,
                                            fontWeight: FontWeight.w700,
                                            color: AppColors.primary,
                                          ),
                                        ),
                                        const SizedBox(height: 5),
                                        Text(
                                          _value(student, 'roll_no'),
                                          style: TextStyle(
                                            fontSize: 13,
                                            color: AppColors.primary.withValues(alpha: 0.7),
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                        const Divider(height: 20),
                                        Row(
                                          children: [
                                            Expanded(
                                              child: _Detail(
                                                label: 'CLASS',
                                                value: _value(student, 'class'),
                                              ),
                                            ),
                                            const SizedBox(width: 12),
                                            Expanded(
                                              child: _Detail(
                                                label: 'BOARD',
                                                value: _value(student, 'board'),
                                              ),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 12),
                                        _Detail(
                                          label: 'SUBJECTS OPTED',
                                          value: subjects == 'Not available'
                                              ? 'Not available'
                                              : subjects,
                                        ),
                                      ],
                                    ),
                                  ),
                                );
                              },
                            ),
                          ),
          ),
        ],
      ),
    );
  }
}

class _Detail extends StatelessWidget {
  final String label;
  final String value;
  const _Detail({required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: TextStyle(
            fontSize: 10,
            letterSpacing: 0.8,
            fontWeight: FontWeight.w700,
            color: AppColors.primary.withValues(alpha: 0.55),
          ),
        ),
        const SizedBox(height: 4),
        Text(
          value,
          style: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w500,
            color: AppColors.primary,
          ),
        ),
      ],
    );
  }
}

class _StatusView extends StatelessWidget {
  final IconData icon;
  final String title;
  final String message;
  final VoidCallback? onRetry;

  const _StatusView({
    required this.icon,
    required this.title,
    required this.message,
    this.onRetry,
  });

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 42, color: AppColors.primary.withValues(alpha: 0.5)),
            const SizedBox(height: 12),
            Text(title, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
            const SizedBox(height: 6),
            Text(message, textAlign: TextAlign.center),
            if (onRetry != null) ...[
              const SizedBox(height: 16),
              OutlinedButton.icon(
                onPressed: onRetry,
                icon: const Icon(Icons.refresh),
                label: const Text('Try again'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
