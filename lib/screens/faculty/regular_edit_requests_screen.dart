import 'package:flutter/material.dart';
import 'package:dio/dio.dart';
import '../../core/api/api_client.dart';
import '../../core/constants/colors.dart';

class RegularEditRequestsScreen extends StatefulWidget {
  final String userId;
  const RegularEditRequestsScreen({super.key, required this.userId});

  @override
  State<RegularEditRequestsScreen> createState() => _RegularEditRequestsScreenState();
}

class _RegularEditRequestsScreenState extends State<RegularEditRequestsScreen> {
  final ApiClient _api = ApiClient();
  final _roll = TextEditingController();
  final _testCode = TextEditingController();
  final _subjectId = TextEditingController(text: '1');
  final _attendanceDate = TextEditingController();
  String _recordType = 'marks';
  String _recordScope = 'regular';
  final _subjectName = TextEditingController();
  String _attendanceValue = 'Present';
  List<Map<String, dynamic>> _requests = [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  String get _id => widget.userId.trim().toUpperCase();
  bool get _isAdmin => _id == 'IG001' || _id == 'IG002';

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _roll.dispose();
    _testCode.dispose();
    _subjectId.dispose();
    _attendanceDate.dispose();
    _subjectName.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      // This is the isolated Test Batch APK. Never call the legacy Regular
      // Batch edit-request endpoint here: that schema is intentionally absent
      // from the Test Batch Railway database.
      final response = await _api.get(
        _isAdmin
            ? '/test-batch/record-edit-requests'
            : '/test-batch/record-edit-requests/mine',
        queryParameters: _isAdmin ? {'adminId': _id} : {'facultyId': _id},
      );
      final data = response.data;
      final raw = data is List
          ? data
          : data is Map && data['requests'] is List
              ? data['requests'] as List
              : <dynamic>[];
      _requests = raw
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e)..['_source'] = 'test_batch')
          .where((r) => r['status'] != 'Applied')
          .where((r) {
            final type = (r['record_type'] ?? '').toString().toLowerCase();
            return (type == 'marks' || type == 'attendance') &&
                (r['roll_no'] ?? '').toString().trim() != '*';
          })
          .toList();
      _requests.sort((a, b) {
        if (_isAdmin) {
          final pendingOrder = (a['status'] == 'Pending' ? 0 : 1) -
              (b['status'] == 'Pending' ? 0 : 1);
          if (pendingOrder != 0) return pendingOrder;
        }
        return DateTime.tryParse((b['created_at'] ?? '').toString())
                ?.compareTo(DateTime.tryParse((a['created_at'] ?? '').toString()) ?? DateTime.fromMillisecondsSinceEpoch(0)) ??
            0;
      });
    } catch (e) {
      if (e is DioException) {
        final data = e.response?.data;
        if (data is Map) {
          _error = (data['detail'] ?? data['error'] ?? data['message'] ?? e.message).toString();
        } else {
          _error = data?.toString() ?? e.message ?? 'Could not load Test Batch edit requests.';
        }
      } else {
        _error = e.toString().replaceFirst('Exception: ', '');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _submitRequest() async {
    if (!_isAdmin) return;
    final roll = _roll.text.trim();
    final testCode = _testCode.text.trim();
    final subjectName = _subjectName.text.trim();
    final subjectId = int.tryParse(_subjectId.text.trim());
    if (roll.isEmpty || (_recordType == 'marks' && testCode.isEmpty) ||
        (_recordType == 'attendance' && (_attendanceDate.text.trim().isEmpty ||
         (_recordScope == 'regular' && (subjectId == null || subjectId <= 0))))) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Fill in the student roll number and all record details.')));
      return;
    }
    setState(() => _saving = true);
    try {
      final isTestBatch = _recordScope == 'test_batch';
      await _api.post(isTestBatch ? '/test-batch/record-edit-requests' : '/record-edit-requests', data: {
        'facultyId': _id, 'recordType': _recordType, 'roll_no': roll,
        if (_recordType == 'marks') 'test_code': testCode,
        if (_recordType == 'attendance' && !isTestBatch) 'subject_id': subjectId,
        if (_recordType == 'attendance' && isTestBatch && subjectName.isNotEmpty) 'subject_name': subjectName,
        if (_recordType == 'attendance') 'attendance_date': _attendanceDate.text.trim(),
        'requested_value': _recordType == 'marks' ? '0' : _attendanceValue,
      });
      if (!mounted) return;
      _roll.clear(); _testCode.clear(); _attendanceDate.clear(); _subjectName.clear();
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('${isTestBatch ? 'Test Batch' : 'Regular Student'} edit approval request sent.')));
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    } finally { if (mounted) setState(() => _saving = false); }
  }

  Future<void> _review(Map<String, dynamic> request, String decision) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(decision == 'approve' ? 'Approve edit request?' : 'Reject edit request?'),
        content: Text('Request #${request['id']} for ${request['student_name'] ?? request['roll_no']}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(decision == 'approve' ? 'Approve' : 'Reject')),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      final source = request['_source'] == 'test_batch' ? 'test-batch/record-edit-requests' : 'record-edit-requests';
      await _api.put('/$source/${request['id']}/review', data: {'adminId': _id, 'decision': decision});
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))));
    }
  }

  Future<void> _apply(Map<String, dynamic> request) async {
    final type = (request['record_type'] ?? '').toString();
    final controller = TextEditingController();
    final value = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Edit approved field'),
        content: TextField(
          controller: controller,
          keyboardType: type == 'marks' ? const TextInputType.numberWithOptions(decimal: true) : TextInputType.text,
          decoration: InputDecoration(
            labelText: type == 'marks' ? 'New marks (or A)' : 'New attendance status',
            hintText: type == 'marks' ? 'Enter marks or A' : 'Present or Absent',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, controller.text.trim()), child: const Text('Save')),
        ],
      ),
    );
    controller.dispose();
    if (value == null || value.trim().isEmpty) return;
    try {
      final source = request['_source'] == 'test_batch' ? 'test-batch/record-edit-requests' : 'record-edit-requests';
      await _api.post('/$source/${request['id']}/apply', data: {
        'facultyId': _id,
        'newValue': value.trim(),
      });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Approved edit saved successfully.')),
        );
      }
      await _load();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Edit Requests'),
        foregroundColor: AppColors.primary,
        backgroundColor: AppColors.surface,
        actions: [IconButton(onPressed: _load, icon: const Icon(Icons.refresh))],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (false)
            Card(
              color: AppColors.surface,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Text('Request permission to edit a record', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: AppColors.primary)),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      value: _recordScope,
                      decoration: const InputDecoration(labelText: 'Student batch', border: OutlineInputBorder()),
                      items: const [DropdownMenuItem(value: 'regular', child: Text('Regular Student')), DropdownMenuItem(value: 'test_batch', child: Text('Test Batch'))],
                      onChanged: (v) => setState(() => _recordScope = v ?? 'regular'),
                    ),
                    const SizedBox(height: 10),
                    DropdownButtonFormField<String>(
                      value: _recordType,
                      decoration: const InputDecoration(labelText: 'Record type', border: OutlineInputBorder()),
                      items: const [
                        DropdownMenuItem(value: 'marks', child: Text('Marks')),
                        DropdownMenuItem(value: 'attendance', child: Text('Attendance')),
                      ],
                      onChanged: (v) => setState(() => _recordType = v ?? 'marks'),
                    ),
                    const SizedBox(height: 10),
                    TextField(controller: _roll, decoration: const InputDecoration(labelText: 'Student roll number', border: OutlineInputBorder())),
                    if (_recordType == 'marks') ...[
                      const SizedBox(height: 10),
                      TextField(controller: _testCode, decoration: const InputDecoration(labelText: 'Test code', border: OutlineInputBorder())),
                    ] else ...[
                      const SizedBox(height: 10),
                      if (_recordScope == 'regular') TextField(controller: _subjectId, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Subject ID (1 Maths, 2 Physics)', border: OutlineInputBorder())) else TextField(controller: _subjectName, decoration: const InputDecoration(labelText: 'Subject name (optional)', border: OutlineInputBorder())),
                      const SizedBox(height: 10),
                      TextField(controller: _attendanceDate, readOnly: true, decoration: const InputDecoration(labelText: 'Attendance date (YYYY-MM-DD)', border: OutlineInputBorder(), suffixIcon: Icon(Icons.calendar_today)), onTap: () async {
                        final now = DateTime.now();
                        final picked = await showDatePicker(context: context, initialDate: now, firstDate: DateTime(now.year - 5), lastDate: DateTime(now.year + 1));
                        if (picked != null && mounted) setState(() => _attendanceDate.text = picked.toIso8601String().split('T').first);
                      }),
                    ],
                    if (_recordType == 'attendance') ...[
                      const SizedBox(height: 10),
                      DropdownButtonFormField<String>(value: _attendanceValue, decoration: const InputDecoration(labelText: 'Requested attendance status', border: OutlineInputBorder()), items: const [DropdownMenuItem(value: 'Present', child: Text('Present')), DropdownMenuItem(value: 'Absent', child: Text('Absent'))], onChanged: (v) => setState(() => _attendanceValue = v ?? 'Present')),
                    ],
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      onPressed: _saving ? null : _submitRequest,
                      icon: const Icon(Icons.send_outlined),
                      label: Text(_saving ? 'Sending...' : 'Send approval request'),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 16),
          Text(_isAdmin ? 'Requests awaiting review' : 'Approved requests', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: AppColors.primary)),
          const SizedBox(height: 8),
          if (_error != null) Card(color: Colors.red.shade50, child: ListTile(title: const Text('Could not load requests'), subtitle: Text(_error!))),
          if (_loading) const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())),
          if (!_loading && _requests.isEmpty) Card(color: AppColors.surface, child: ListTile(title: Text(_isAdmin ? 'No edit requests found.' : 'No approved requests available.'), subtitle: const Text('Pull down or tap refresh to check again.'))),
          ..._requests.map((r) {
            final status = (r['status'] ?? 'Pending').toString();
            final type = (r['record_type'] ?? 'marks').toString();
            final student = (r['student_name'] ?? r['roll_no'] ?? '-').toString();
            final record = type == 'attendance' ? 'Attendance • ${r['attendance_date'] ?? '-'}' : 'Marks • ${r['test_code'] ?? '-'}';
            return Card(
              color: AppColors.surface,
              margin: const EdgeInsets.only(bottom: 10),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(student, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                  const SizedBox(height: 4),
                  Text('${r['_source'] == 'test_batch' ? 'Test Batch' : 'Regular Student'} • Request #${r['id']}'),
                  const SizedBox(height: 4),
                  Text(record),
                  const SizedBox(height: 6),
                  Text('Faculty: ${r['requested_by_name'] ?? r['requested_by'] ?? '-'}'),
                  const SizedBox(height: 6),
                  Chip(label: Text(status)),
                  if (_isAdmin && status == 'Pending') Row(children: [
                    Expanded(child: FilledButton(onPressed: () => _review(r, 'approve'), child: const Text('Approve'))),
                    const SizedBox(width: 8),
                    Expanded(child: OutlinedButton(onPressed: () => _review(r, 'decline'), child: const Text('Reject'))),
                  ]),
                  if (!_isAdmin && status == 'Approved') SizedBox(width: double.infinity, child: FilledButton.icon(onPressed: () => _apply(r), icon: const Icon(Icons.check_circle_outline), label: const Text('Apply approved edit'))),
                ]),
              ),
            );
          }),
        ],
      ),
    );
  }
}
