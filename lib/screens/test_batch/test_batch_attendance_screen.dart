import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/constants/colors.dart';
import '../../providers/test_batch_provider.dart';

class TestBatchAttendanceScreen extends StatelessWidget {
  const TestBatchAttendanceScreen({super.key});

  String _formatDate(dynamic value) {
    if (value == null) return '-';
    final parsed = DateTime.tryParse(value.toString());
    if (parsed == null) return value.toString().split('T').first;
    final local = parsed.toLocal();
    return '${local.day.toString().padLeft(2, '0')}-${local.month.toString().padLeft(2, '0')}-${local.year}';
  }

  @override
  Widget build(BuildContext context) {
    final provider = context.watch<TestBatchProvider>();
    final records = provider.attendance;
    final present = records.where((item) => item['status']?.toString().toLowerCase() == 'present').length;
    final total = records.length;

    return Scaffold(
      backgroundColor: const Color(0xFFECECEF),
      appBar: AppBar(backgroundColor: AppColors.primary, foregroundColor: Colors.white, title: const Text('Attendance')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const SizedBox(height: 4),
          const Text(
            'Select Subject',
            style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: AppColors.primary),
          ),
          const SizedBox(height: 12),
          if (provider.isMathematicsRegistered)
            _SubjectCard(
              subject: 'Mathematics',
              icon: Icons.calculate_outlined,
              records: _subjectRecords(records, 'Mathematics'),
              formatDate: _formatDate,
            ),
          if (provider.isMathematicsRegistered && provider.isPhysicsRegistered)
            const SizedBox(height: 14),
          if (provider.isPhysicsRegistered)
            _SubjectCard(
              subject: 'Physics',
              icon: Icons.science_outlined,
              records: _subjectRecords(records, 'Physics'),
              formatDate: _formatDate,
            ),
          if (!provider.isMathematicsRegistered && !provider.isPhysicsRegistered)
            const Padding(
              padding: EdgeInsets.only(top: 40),
              child: Text(
                'No registered subjects are available.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Color(0xFF6B7280)),
              ),
            ),        ],
      ),
    );
  }
}

class _SubjectCard extends StatelessWidget {
  final String subject;
  final IconData icon;
  final List<Map<String, dynamic>> records;
  final String Function(dynamic) formatDate;

  const _SubjectCard({required this.subject, required this.icon, required this.records, required this.formatDate});

  @override
  Widget build(BuildContext context) {
    final present = records.where((item) => item['status']?.toString().toLowerCase() == 'present').length;
    final total = records.length;
    final percentage = total > 0 ? present / total * 100 : 0.0;

    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(18),
      elevation: 3,
      child: InkWell(
        onTap: () => Navigator.of(context).push(
          MaterialPageRoute(
            builder: (_) => _SubjectAttendanceScreen(subject: subject, records: records, formatDate: formatDate),
          ),
        ),
        mouseCursor: SystemMouseCursors.click,
        borderRadius: BorderRadius.circular(18),
        splashColor: AppColors.primary.withValues(alpha: 0.08),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Row(
            children: [
              Icon(icon, color: AppColors.primary, size: 32),
              const SizedBox(width: 15),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(subject, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: AppColors.primary)),
                    const SizedBox(height: 5),
                    Text(
                      records.isEmpty ? 'No attendance records' : present.toString() + ' / ' + total.toString() + ' tests attended',
                      style: const TextStyle(color: Color(0xFF6B7280)),
                    ),
                    if (records.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 5),
                        child: Text(percentage.toStringAsFixed(1) + '%', style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.primary)),
                      ),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right_rounded, color: AppColors.primary, size: 32),
            ],
          ),
        ),
      ),
    );
  }
}

class _SubjectAttendanceScreen extends StatelessWidget {
  final String subject;
  final List<Map<String, dynamic>> records;
  final String Function(dynamic) formatDate;

  const _SubjectAttendanceScreen({required this.subject, required this.records, required this.formatDate});

  @override
  Widget build(BuildContext context) {
    final present = records.where((item) => item['status']?.toString().toLowerCase() == 'present').length;
    final total = records.length;
    final percentage = total > 0 ? present / total * 100 : 0.0;

    return Scaffold(
      backgroundColor: const Color(0xFFECECEF),
      appBar: AppBar(
        backgroundColor: AppColors.primary,
        foregroundColor: Colors.white,
        title: Text(subject + ' Attendance'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const SizedBox(height: 4),
          const SizedBox(height: 22),
          const Text('Attendance Records', style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: AppColors.primary)),
          const SizedBox(height: 12),
          if (records.isEmpty)
            const Card(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text('No attendance records are available yet.', textAlign: TextAlign.center, style: TextStyle(color: Color(0xFF6B7280))),
              ),
            )
          else
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: _AttendanceColumn(
                    title: 'Present',
                    color: Colors.green,
                    records: records.where((item) => item['status']?.toString().toLowerCase() == 'present').toList(),
                    formatDate: formatDate,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _AttendanceColumn(
                    title: 'Absent',
                    color: Colors.red,
                    records: records.where((item) => item['status']?.toString().toLowerCase() == 'absent').toList(),
                    formatDate: formatDate,
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

  List<Map<String, dynamic>> _subjectRecords(
    List<Map<String, dynamic>> records,
    String subject,
  ) {
    return records.where((item) {
      final name = item['subject_name']?.toString().toLowerCase() ?? '';
      final code = item['test_code']?.toString().toUpperCase() ?? '';
      if (name.isNotEmpty) {
        return subject == 'Mathematics' ? name.contains('math') : name.contains('physics');
      }
      if (code.length >= 4) {
        return subject == 'Mathematics' ? code[3] == 'M' : code[3] == 'P';
      }
      return false;
    }).toList();
  }

class _SummaryCard extends StatelessWidget {
  final String title;
  final String value;
  const _SummaryCard({required this.title, required this.value});

  @override
  Widget build(BuildContext context) => Card(
    elevation: 2,
    child: Padding(
      padding: const EdgeInsets.all(17),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(title, style: const TextStyle(color: Color(0xFF6B7280))),
        const SizedBox(height: 7),
        Text(value, style: const TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: AppColors.primary)),
      ]),
    ),
  );
}


class _AttendanceColumn extends StatelessWidget {
  final String title;
  final Color color;
  final List<Map<String, dynamic>> records;
  final String Function(dynamic) formatDate;

  const _AttendanceColumn({
    required this.title,
    required this.color,
    required this.records,
    required this.formatDate,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(vertical: 11, horizontal: 6),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(10),
          ),
          child: Text(
            '$title (${records.length})',
            textAlign: TextAlign.center,
            style: TextStyle(fontWeight: FontWeight.w800, color: color.shade700),
          ),
        ),
        const SizedBox(height: 8),
        if (records.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 14, horizontal: 4),
            child: Text('No records', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: Color(0xFF6B7280))),
          )
        else
          ...records.map((item) {
            final changedAt = DateTime.tryParse((item['edited_at'] ?? item['marked_at'] ?? '').toString())?.toLocal();
            final changedAtText = changedAt == null ? '-' : changedAt.toString().split('.').first;
            return Card(
              elevation: 1,
              margin: const EdgeInsets.only(bottom: 8),
              child: Padding(
                padding: const EdgeInsets.all(9),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(item['test_code']?.toString() ?? '-', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: AppColors.primary)),
                    const SizedBox(height: 5),
                    Text(formatDate(item['attendance_date']), style: const TextStyle(fontSize: 12)),
                    const SizedBox(height: 4),
                    Text('By: ${(item['edited_by_name'] ?? item['marked_by_name'] ?? '-').toString()}', style: const TextStyle(fontSize: 10, color: Color(0xFF6B7280))),
                    Text(changedAtText, style: const TextStyle(fontSize: 10, color: Color(0xFF6B7280))),
                  ],
                ),
              ),
            );
          }),
      ],
    );
  }
}
