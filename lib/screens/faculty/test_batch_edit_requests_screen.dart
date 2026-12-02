import 'package:flutter/material.dart';
import 'package:dio/dio.dart';

import '../../core/api/api_client.dart';
import '../../core/constants/colors.dart';

/// Test Batch edit workflow shared by Admin (review) and Faculty (request).
/// This screen uses the same API contract as the web dashboard.
class TestBatchEditRequestsScreen extends StatefulWidget {
  final String userId;
  const TestBatchEditRequestsScreen({super.key, required this.userId});

  @override
  State<TestBatchEditRequestsScreen> createState() =>
      _TestBatchEditRequestsScreenState();
}

class _TestBatchEditRequestsScreenState
    extends State<TestBatchEditRequestsScreen> {
  final ApiClient _api = ApiClient();
  final _formKey = GlobalKey<FormState>();
  final _roll = TextEditingController();
  final _testCode = TextEditingController();
  final _subject = TextEditingController();
  final _date = TextEditingController();
  final _note = TextEditingController();
  String _type = 'marks';
  bool _loading = true;
  bool _saving = false;
  String? _error;
  List<Map<String, dynamic>> _requests = [];

  String get _id => widget.userId.trim().toUpperCase();
  bool get _isAdmin => _id == 'IG001' || _id == 'IG002';

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final controller in [
      _roll, _testCode, _subject, _date, _note,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  String _errorText(Object error) {
    if (error is DioException) {
      final data = error.response?.data;
      if (data is Map) {
        final message = (data['detail'] ?? data['error'] ?? data['message'])?.toString().trim();
        if (message != null && message.isNotEmpty) return message;
      }
      if (data is String && data.trim().isNotEmpty) return data.trim();
      final status = error.response?.statusCode;
      if (status != null) return 'Request failed (HTTP $status). Please refresh and try again.';
      return 'Could not connect to the server. Check your connection and try again.';
    }
    return error.toString().replaceFirst('Exception: ', '').trim();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final response = await _api.get(
        _isAdmin
            ? '/test-batch/record-edit-requests'
            : '/test-batch/record-edit-requests/mine',
        queryParameters: _isAdmin ? {'adminId': _id} : {'facultyId': _id},
      );
      final data = response.data;
      final rows = data is List
          ? data
          : data is Map && data['requests'] is List
              ? data['requests'] as List
              : <dynamic>[];
      if (!mounted) return;
      setState(() {
        _requests = rows
            .whereType<Map>()
            .map((row) => Map<String, dynamic>.from(row))
            // This mobile screen is only for individual marks and attendance
            // edit approvals. Keep schedule and whole-test bulk requests out.
            .where((request) {
              final type = (request['record_type'] ?? '')
                  .toString()
                  .trim()
                  .toLowerCase();
              final rollNo = (request['roll_no'] ?? '')
                  .toString()
                  .trim()
                  .toUpperCase();
              return (type == 'marks' || type == 'attendance') &&
                  rollNo != '*';
            })
            .toList();
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() { _error = _errorText(error); _loading = false; });
    }
  }

  Future<void> _submit() async {
    if (!_isAdmin) return;
    if (!_formKey.currentState!.validate()) return;
    setState(() { _saving = true; _error = null; });
    try {
      await _api.post('/test-batch/record-edit-requests', data: {
        'facultyId': _id,
        'recordType': _type,
        'roll_no': _roll.text.trim().toUpperCase(),
        if (_type == 'marks') ...{
          'test_code': _testCode.text.trim().toUpperCase(),
          'subject_name': _subject.text.trim(),
        },
        if (_type == 'attendance') 'attendance_date': _date.text.trim(),
        'requested_value': 'EDIT_PERMISSION',
      });
      _roll.clear(); _testCode.clear(); _subject.clear(); _date.clear();
      await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Edit request sent to Admin.')),
        );
      }
    } catch (error) {
      if (mounted) setState(() => _error = _errorText(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _review(Map<String, dynamic> request, String decision) async {
    final id = request['id'];
    if (id == null) return;
    setState(() { _saving = true; _error = null; });
    try {
      await _api.put(
        '/test-batch/record-edit-requests/$id/review',
        data: {
          'adminId': _id,
          'decision': decision,
          'note': _note.text.trim(),
        },
      );
      _note.clear();
      await _load();
    } catch (error) {
      if (mounted) setState(() => _error = _errorText(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _applyApproved(Map<String, dynamic> request) async {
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
    final id = request['id'];
    if (id == null) return;
    setState(() { _saving = true; _error = null; });
    try {
      await _api.post('/test-batch/record-edit-requests/$id/apply', data: {
        'facultyId': _id,
        'newValue': value.trim(),
      });
      await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Approved edit saved successfully.')),
        );
      }
    } catch (error) {
      if (mounted) setState(() => _error = _errorText(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  String? _required(String? value) =>
      value == null || value.trim().isEmpty ? 'Required' : null;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: Text(_isAdmin ? 'Review Edit Requests' : 'My Edit Requests'),
        foregroundColor: AppColors.primary,
        backgroundColor: AppColors.surface,
        actions: [IconButton(onPressed: _load, icon: const Icon(Icons.refresh))],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            // Faculty edit-request submission is disabled in the mobile app.
            if (_error != null)
              Card(child: Padding(
                padding: const EdgeInsets.all(12),
                child: Text(_error!, style: const TextStyle(color: Colors.red)),
              )),
            Text(
              _isAdmin ? 'Faculty requests' : 'Request history',
              style: const TextStyle(
                color: AppColors.primary, fontSize: 18,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 10),
            if (_loading) const Center(child: CircularProgressIndicator()),
            if (!_loading && _requests.isEmpty)
              const Card(child: ListTile(title: Text('No edit requests found.'))),
            ..._requests.map(_requestCard),
          ],
        ),
      ),
    );
  }

  Widget _requestForm() => Card(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Form(
        key: _formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Request permission to edit',
              style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800,
                color: AppColors.primary)),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              value: _type,
              decoration: const InputDecoration(
                labelText: 'Record type', border: OutlineInputBorder()),
              items: const [
                DropdownMenuItem(value: 'marks', child: Text('Marks')),
                DropdownMenuItem(value: 'attendance', child: Text('Attendance')),
              ],
              onChanged: (value) => setState(() => _type = value ?? 'marks'),
            ),
            const SizedBox(height: 10),
            TextFormField(controller: _roll, validator: _required,
              decoration: const InputDecoration(labelText: 'Student roll number',
                border: OutlineInputBorder())),
            if (_type == 'marks') ...[
              const SizedBox(height: 10),
              TextFormField(controller: _testCode, validator: _required,
                decoration: const InputDecoration(labelText: 'Test code',
                  border: OutlineInputBorder())),
              const SizedBox(height: 10),
              TextFormField(controller: _subject,
                decoration: const InputDecoration(labelText: 'Subject (optional)',
                  border: OutlineInputBorder())),
            ] else ...[
              const SizedBox(height: 10),
              TextFormField(controller: _date, validator: (v) {
                if (v == null || !RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(v.trim())) {
                  return 'Use YYYY-MM-DD';
                }
                return null;
              }, decoration: const InputDecoration(labelText: 'Attendance date (YYYY-MM-DD)',
                border: OutlineInputBorder())),
            ],
            const SizedBox(height: 10),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: _saving ? null : _submit,
              child: Text(_saving ? 'Sending...' : 'Send edit request'),
            ),
          ],
        ),
      ),
    ),
  );

  Widget _requestCard(Map<String, dynamic> request) {
    final status = (request['status'] ?? 'Pending').toString();
    final isPending = status.toLowerCase() == 'pending';
    final type = (request['record_type'] ?? '').toString();
    final record = type == 'marks'
        ? 'Test ${request['test_code'] ?? '-'} · ${request['subject_name'] ?? '-'}'
        : 'Attendance · ${request['attendance_date'] ?? '-'}';
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Expanded(child: Text(
                '${request['student_name'] ?? request['roll_no'] ?? 'Student'} (${request['roll_no'] ?? '-'})',
                style: const TextStyle(fontWeight: FontWeight.w800))),
              Chip(label: Text(status)),
            ]),
            Text(record),
            Text('Faculty: ${request['requested_by_name'] ?? request['requested_by'] ?? '-'}'),
            const Text('Permission requested to edit this field.'),
            if (!_isAdmin && status.toLowerCase() == 'approved') ...[
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: _saving ? null : () => _applyApproved(request),
                  child: const Text('Apply approved change'),
                ),
              ),
            ],
            if (_isAdmin && isPending) ...[
              const SizedBox(height: 10),
              TextField(controller: _note,
                decoration: const InputDecoration(labelText: 'Review note (optional)',
                  border: OutlineInputBorder())),
              const SizedBox(height: 8),
              Row(children: [
                Expanded(child: OutlinedButton(
                  onPressed: _saving ? null : () => _review(request, 'decline'),
                  child: const Text('Reject'))),
                const SizedBox(width: 10),
                Expanded(child: FilledButton(
                  onPressed: _saving ? null : () => _review(request, 'approve'),
                  child: const Text('Approve'))),
              ]),
            ],
          ],
        ),
      ),
    );
  }
}
