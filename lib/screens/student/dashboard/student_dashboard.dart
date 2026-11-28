import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';

import '../../../providers/auth_provider.dart';
import '../../../providers/test_batch_provider.dart';
import '../../../routes/app_routes.dart';

const _navy = Color(0xFF000351);
const _page = Color(0xFFF5F6FA);

class StudentDashboard extends StatefulWidget {
  const StudentDashboard({super.key});

  @override
  State<StudentDashboard> createState() => _StudentDashboardState();
}

class _StudentDashboardState extends State<StudentDashboard> {
  String _loadedId = '';

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final user = context.read<AuthProvider>().user;
    final id = user?.id.trim().toUpperCase() ?? '';
    if (id.isEmpty || !user!.isTestBatchStudent || id == _loadedId) return;
    _loadedId = id;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<TestBatchProvider>().load(id);
    });
  }

  Future<void> _logout() async {
    await context.read<AuthProvider>().logout();
    if (mounted) context.go(AppRoutes.login);
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();
    final user = auth.user;
    final isTestBatch = user?.isTestBatchStudent ?? false;
    final provider = context.watch<TestBatchProvider>();

    return Scaffold(
      backgroundColor: _page,
      appBar: AppBar(
        backgroundColor: Colors.white,
        foregroundColor: _navy,
        elevation: 0,
        title: const Text(
          'Student Portal',
          style: TextStyle(color: _navy, fontWeight: FontWeight.w700),
        ),
        actions: [
          IconButton(
            tooltip: 'Sign out',
            onPressed: _logout,
            icon: const Icon(Icons.logout_rounded),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          if (isTestBatch && user != null) {
            await provider.load(user.id.trim().toUpperCase());
          }
        },
        child: ListView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
          children: [
            Container(
              padding: const EdgeInsets.all(22),
              decoration: BoxDecoration(
                color: _navy,
                borderRadius: BorderRadius.circular(22),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('WELCOME BACK',
                      style: TextStyle(color: Colors.white70, letterSpacing: 1.3, fontSize: 12)),
                  const SizedBox(height: 8),
                  Text(
                    (user?.name.trim().isNotEmpty ?? false) ? user!.name : 'Student',
                    style: const TextStyle(color: Colors.white, fontSize: 25, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  Text(user?.id ?? '', style: const TextStyle(color: Colors.white70, fontSize: 14)),
                ],
              ),
            ),
            const SizedBox(height: 22),
            const Text('YOUR LEARNING',
                style: TextStyle(color: _navy, fontWeight: FontWeight.w700, letterSpacing: 1.1)),
            const SizedBox(height: 12),
            _FeatureTile(
              title: 'Test Registration',
              subtitle: 'Browse available tests and register for a slot',
              icon: Icons.event_available_outlined,
              onTap: isTestBatch ? () => context.push(AppRoutes.testBatchRegistration) : null,
            ),
            const SizedBox(height: 12),
            _FeatureTile(
              title: 'Marks',
              subtitle: isTestBatch ? 'View your test results' : 'Test results will appear here',
              icon: Icons.assessment_outlined,
              trailing: isTestBatch && !provider.isLoading && provider.student != null
                  ? '${provider.marks.length}'
                  : null,
              onTap: isTestBatch ? () => context.push(AppRoutes.testBatchMarks) : null,
            ),
            const SizedBox(height: 12),
            _FeatureTile(
              title: 'Attendance',
              subtitle: isTestBatch ? 'Review your test attendance' : 'Test attendance will appear here',
              icon: Icons.fact_check_outlined,
              trailing: isTestBatch && !provider.isLoading && provider.student != null
                  ? '${provider.attendancePercentage.toStringAsFixed(1)}%'
                  : null,
              onTap: isTestBatch ? () => context.push(AppRoutes.testBatchAttendance) : null,
            ),
            const SizedBox(height: 20),
            if (isTestBatch && provider.error != null && provider.student == null)
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Text(provider.error!, style: const TextStyle(color: Colors.redAccent)),
              ),
            if (!isTestBatch)
              const Padding(
                padding: EdgeInsets.only(top: 4),
                child: Text(
                  'Your account is signed in. Test Batch services will be available when your account is enabled for them.',
                  style: TextStyle(color: Color(0xFF6B7280), height: 1.4),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _FeatureTile extends StatelessWidget {
  final String title;
  final String subtitle;
  final IconData icon;
  final String? trailing;
  final VoidCallback? onTap;

  const _FeatureTile({
    required this.title,
    required this.subtitle,
    required this.icon,
    this.trailing,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Container(
                width: 48,
                height: 48,
                decoration: BoxDecoration(
                  color: const Color(0xFFEDEEFF),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Icon(icon, color: _navy, size: 25),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: const TextStyle(color: _navy, fontSize: 16, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 4),
                    Text(subtitle, style: const TextStyle(color: Color(0xFF707486), fontSize: 12.5, height: 1.35)),
                  ],
                ),
              ),
              if (trailing != null) ...[
                const SizedBox(width: 8),
                Text(trailing!, style: const TextStyle(color: _navy, fontWeight: FontWeight.w700)),
              ],
              if (onTap != null)
                const Padding(
                  padding: EdgeInsets.only(left: 6),
                  child: Icon(Icons.chevron_right_rounded, color: _navy),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
