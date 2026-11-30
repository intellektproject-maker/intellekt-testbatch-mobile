import 'dart:math';

import 'package:flutter/material.dart';

import '../../core/api/api_client.dart';
import '../../core/constants/colors.dart';

/// Faculty/admin view for answer-sheet requests only.
class FacultyEnquiriesRequestsScreen extends StatefulWidget {
  final String adminId;
  const FacultyEnquiriesRequestsScreen({super.key, required this.adminId});

  @override
  State<FacultyEnquiriesRequestsScreen> createState() =>
      _FacultyEnquiriesRequestsScreenState();
}

class _FacultyEnquiriesRequestsScreenState
    extends State<FacultyEnquiriesRequestsScreen> {
  final ApiClient _api = ApiClient();
  List<Map<String, dynamic>> _requests = [];
  bool _loading = true;
  String? _error;
  static const int _pageSize = 8;
  int _page = 0;

  @override
  void initState() {
    super.initState();
    _loadRequests();
  }

  Future<void> _loadRequests() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final response = await _api.get('/answer-sheet-requests');
      if (response.data is! List) {
        throw Exception('Unexpected requests response.');
      }
      final requests = (response.data as List)
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      if (!mounted) return;
      setState(() {
        _requests = requests;
        _page = _page.clamp(0, max(0, (requests.length / _pageSize).ceil() - 1));
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error.toString().replaceFirst('Exception: ', '');
        _loading = false;
      });
    }
  }

  Future<void> _completeRequest(Map<String, dynamic> request) async {
    final id = request['id'];
    if (id == null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Mark request completed?'),
        content: Text(
          'Remove the answer-sheet request for ${request['student_name'] ?? request['roll_no'] ?? 'this student'} from the list?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Complete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await _api.delete('/answer-sheet-requests/${Uri.encodeComponent(id.toString())}');
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Request marked completed.')),
      );
      await _loadRequests();
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'Could not complete request: ${error.toString().replaceFirst('Exception: ', '')}',
            ),
          ),
        );
      }
    }
  }

  Widget _requestList() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off_outlined, size: 42),
              const SizedBox(height: 10),
              Text(_error!, textAlign: TextAlign.center),
              const SizedBox(height: 14),
              OutlinedButton(onPressed: _loadRequests, child: const Text('Retry')),
            ],
          ),
        ),
      );
    }
    if (_requests.isEmpty) {
      return const Center(child: Text('No answer-sheet requests found.'));
    }

    final pageCount = max(1, (_requests.length / _pageSize).ceil());
    final safePage = _page.clamp(0, pageCount - 1);
    final pageItems = _requests.skip(safePage * _pageSize).take(_pageSize).toList();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Align(
            alignment: Alignment.centerLeft,
            child: Text(
              '${_requests.length} requests',
              style: TextStyle(
                color: AppColors.primary.withValues(alpha: 0.72),
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _loadRequests,
            child: ListView.separated(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
              itemCount: pageItems.length,
              separatorBuilder: (_, __) => const SizedBox(height: 10),
              itemBuilder: (context, index) {
                final item = pageItems[index];
                final name = (item['student_name'] ?? item['roll_no'] ?? 'Student').toString();
                return Card(
                  color: AppColors.surface,
                  elevation: 1,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          name,
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w800,
                            color: AppColors.primary,
                          ),
                        ),
                        const SizedBox(height: 8),
                        _RequestDetail(label: 'ROLL NUMBER', value: item['roll_no']?.toString() ?? '-'),
                        _RequestDetail(label: 'CLASS', value: item['class_name']?.toString() ?? '-'),
                        _RequestDetail(label: 'TEST CODE', value: item['test_code']?.toString() ?? '-'),
                        _RequestDetail(label: 'STATUS', value: item['status']?.toString() ?? 'Pending'),
                        if ((item['requested_phone'] ?? '').toString().trim().isNotEmpty)
                          _RequestDetail(label: 'PHONE', value: item['requested_phone'].toString()),
                        const SizedBox(height: 8),
                        Align(
                          alignment: Alignment.centerRight,
                          child: FilledButton.tonalIcon(
                            onPressed: () => _completeRequest(item),
                            icon: const Icon(Icons.check_circle_outline),
                            label: const Text('Complete'),
                          ),
                        ),
                      ],
                    ),
                  ),
                );
              },
            ),
          ),
        ),
        if (pageCount > 1)
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  TextButton(
                    onPressed: safePage > 0 ? () => setState(() => _page = safePage - 1) : null,
                    child: const Text('Previous'),
                  ),
                  Text('${safePage + 1} / $pageCount'),
                  TextButton(
                    onPressed: safePage < pageCount - 1 ? () => setState(() => _page = safePage + 1) : null,
                    child: const Text('Next'),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: AppColors.background,
        appBar: AppBar(
          title: const Text('Requests'),
          foregroundColor: AppColors.primary,
          backgroundColor: AppColors.surface,
          actions: [
            IconButton(
              tooltip: 'Refresh requests',
              onPressed: _loadRequests,
              icon: const Icon(Icons.refresh),
            ),
          ],
        ),
        body: _requestList(),
      );
}

class _RequestDetail extends StatelessWidget {
  final String label;
  final String value;
  const _RequestDetail({required this.label, required this.value});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 7),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              width: 94,
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 10,
                  letterSpacing: 0.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.primary.withValues(alpha: 0.55),
                ),
              ),
            ),
            Expanded(
              child: Text(
                value,
                style: const TextStyle(fontSize: 13, color: AppColors.primary),
              ),
            ),
          ],
        ),
      );
}
