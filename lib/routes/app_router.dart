import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../providers/auth_provider.dart';
import '../screens/auth/change_password.dart';
import '../screens/auth/login_screen.dart';
import '../screens/onboarding/welcome_screen.dart';
import '../screens/splash/splash_screen.dart';
import '../screens/faculty/faculty_profile_shell.dart';
import '../screens/faculty/faculty_notifications_screen.dart';
import '../screens/faculty/faculty_tasks_screen.dart';
import '../screens/faculty/test_batch_admin_tests_screen.dart';
import '../screens/faculty/test_batch_student_status_screen.dart';
import '../screens/faculty/test_batch_admin_actions_screen.dart';
import '../screens/faculty/test_batch_edit_requests_screen.dart';
import '../screens/faculty/registered_students_screen.dart';
import '../screens/faculty/faculty_post_test_screen.dart';
import '../screens/faculty/faculty_enter_marks_screen.dart';
import '../screens/faculty/faculty_enter_attendance_screen.dart';
import '../screens/faculty/faculty_enquiries_requests_screen.dart';
import '../screens/faculty/faculty_student_records_screen.dart';
import '../screens/faculty/manage_students_screen.dart';
import '../screens/faculty/manage_faculty_screen.dart';

import '../screens/student/dashboard/student_dashboard.dart';
import '../screens/student/attendance/attendance_screen.dart'
    as student_attendance;
import '../screens/student/marks/marks_screen.dart';
import '../screens/student/test_schedule/test_schedule_screen.dart';
import '../screens/student/fees/fee_screen.dart';
import '../screens/student/useful_links/useful_links_screen.dart';
import '../screens/student/request_pdf/request_pdf_screen.dart';
import '../screens/test_batch/test_batch_dashboard.dart';
import '../screens/test_batch/test_batch_registration.dart';
import '../screens/test_batch/academic_overview_screen.dart';
import '../screens/test_batch/test_batch_marks_screen.dart';
import '../screens/test_batch/test_batch_attendance_screen.dart';

import 'app_routes.dart';

class AppRouter {
  AppRouter._();

  static GoRouter createRouter(AuthProvider authProvider) {
    return GoRouter(
      debugLogDiagnostics: true,
      initialLocation: AppRoutes.splash,
      refreshListenable: authProvider,
      redirect: (context, state) {
        final location = state.matchedLocation;
        debugPrint('[RouterGuard] requested=$location initialized=${authProvider.isInitialized} loggedIn=${authProvider.isLoggedIn} faculty=${authProvider.isFaculty} testBatch=${authProvider.isTestBatchStudent} student=${authProvider.isStudent}');

        if (!authProvider.isInitialized) {
          if (location != AppRoutes.splash) {
            debugPrint('[RouterGuard] redirecting $location -> ${AppRoutes.splash}: auth not initialized');
            return AppRoutes.splash;
          }
          return null;
        }

        final isLoggedIn = authProvider.isLoggedIn;
        final isAuthenticationPage = location == AppRoutes.splash ||
            location == AppRoutes.welcome ||
            location == AppRoutes.login;
        final isTestBatchPage = location == AppRoutes.testBatchDashboard ||
            location == AppRoutes.testBatchRegistration ||
            location == AppRoutes.testBatchAcademicOverview ||
            location == AppRoutes.testBatchMarks ||
            location == AppRoutes.testBatchAttendance;
        final isStudentPage = location == AppRoutes.studentDashboard ||
            location == AppRoutes.studentAttendance ||
            location == AppRoutes.studentMarks ||
            location == AppRoutes.studentTestSchedule ||
            location == AppRoutes.studentFee ||
            location == AppRoutes.studentUsefulLinks ||
            location == AppRoutes.studentRequestPdf;
        final isFacultyPage = location == AppRoutes.facultyProfile ||
            location == AppRoutes.facultyNotifications ||
            location == AppRoutes.facultyTasks ||
            location == AppRoutes.testBatchAdminTests ||
            location == AppRoutes.testBatchStudentStatus ||
            location == AppRoutes.testBatchAdminActions ||
            location == AppRoutes.testBatchEditRequests ||
            location == AppRoutes.testBatchEnterMarks ||
            location == AppRoutes.testBatchEnterAttendance ||
            location == AppRoutes.facultyRegisteredStudents ||
            location == AppRoutes.facultyPostTest ||
            location == AppRoutes.facultyEnterMarks ||
            location == AppRoutes.facultyEnterAttendance ||
            location == AppRoutes.facultyEnquiriesRequests ||
            location == AppRoutes.facultyStudentRecords ||
            location == AppRoutes.manageStudents ||
            location == AppRoutes.manageFaculty;

        if (isLoggedIn && isAuthenticationPage) {
          debugPrint('[RouterGuard] authenticated user opened auth page; choosing role landing page');
          if (authProvider.user!.mustResetPassword) {
            return AppRoutes.changePassword;
          }
          if (authProvider.isFaculty) return AppRoutes.facultyProfile;
          if (authProvider.isTestBatchStudent) return AppRoutes.testBatchDashboard;
          if (authProvider.isStudent) return AppRoutes.studentDashboard;
        }

        if (!isLoggedIn &&
            (isStudentPage ||
                isTestBatchPage ||
                isFacultyPage ||
                location == AppRoutes.changePassword)) {
          return AppRoutes.login;
        }

        if (isLoggedIn && isTestBatchPage && !authProvider.isTestBatchStudent) {
          return authProvider.isFaculty
              ? AppRoutes.facultyProfile
              : AppRoutes.studentDashboard;
        }

        if (isLoggedIn && isFacultyPage && !authProvider.isFaculty) {
          final destination = authProvider.isStudent
              ? AppRoutes.studentDashboard
              : AppRoutes.login;
          debugPrint('[RouterGuard] BLOCKED faculty route $location -> $destination; faculty role is false');
          return destination;
        }

        if (isLoggedIn && isStudentPage && !authProvider.isRegularStudent) {
          if (authProvider.isTestBatchStudent) return AppRoutes.testBatchDashboard;
          return authProvider.isFaculty
              ? AppRoutes.facultyProfile
              : AppRoutes.login;
        }

        debugPrint('[RouterGuard] allowing route $location');
        return null;
      },
      routes: [
        GoRoute(path: AppRoutes.splash, builder: (context, state) => const SplashScreen()),
        GoRoute(path: AppRoutes.welcome, builder: (context, state) => const WelcomeScreen()),
        GoRoute(path: AppRoutes.login, builder: (context, state) => const LoginScreen()),
        GoRoute(path: AppRoutes.changePassword, builder: (context, state) => const ChangePasswordScreen()),
        GoRoute(
          path: AppRoutes.facultyProfile,
          builder: (context, state) => FacultyProfileShell(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
            authProvider: authProvider,
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyNotifications,
          builder: (context, state) => FacultyNotificationsScreen(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyTasks,
          builder: (context, state) => FacultyTasksScreen(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
            // Admins need the all-faculty task list for overdue alerts;
            // faculty members land on their own checklist.
            facultyOnly: !(authProvider.user?.isAdmin ?? false),
            initialFilter: state.uri.queryParameters['filter'] ?? 'All',
            initialTaskId: state.uri.queryParameters['taskId'],
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyRegisteredStudents,
          builder: (context, state) => const RegisteredStudentsScreen(),
        ),
        GoRoute(
          path: AppRoutes.manageFaculty,
          builder: (context, state) => ManageFacultyScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.manageStudents,
          builder: (context, state) => ManageStudentsScreen(
            userId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyStudentRecords,
          redirect: (context, state) {
            final userId = authProvider.user?.id.trim().toUpperCase() ?? '';
            if (!const {'IG001', 'IG002'}.contains(userId)) {
              return AppRoutes.facultyProfile;
            }
            return null;
          },
          builder: (context, state) => FacultyStudentRecordsScreen(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyEnquiriesRequests,
          redirect: (context, state) {
            final userId = authProvider.user?.id.trim().toUpperCase() ?? '';
            if (!const {'IG001', 'IG002'}.contains(userId)) {
              return AppRoutes.facultyProfile;
            }
            return null;
          },
          builder: (context, state) => FacultyEnquiriesRequestsScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyEnterAttendance,
          builder: (context, state) => FacultyEnterAttendanceScreen(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyEnterMarks,
          builder: (context, state) => FacultyEnterMarksScreen(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.facultyPostTest,
          builder: (context, state) => FacultyPostTestScreen(
            facultyId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchAdminActions,
          builder: (context, state) => TestBatchAdminActionsScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchEditRequests,
          builder: (context, state) => TestBatchEditRequestsScreen(
            userId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchEnterMarks,
          builder: (context, state) => TestBatchAdminActionsScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
            initialTabIndex: 1,
            standaloneFeature: true,
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchEnterAttendance,
          builder: (context, state) => TestBatchAdminActionsScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
            initialTabIndex: 2,
            standaloneFeature: true,
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchAdminTests,
          builder: (context, state) => TestBatchAdminTestsScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchStudentStatus,
          builder: (context, state) => TestBatchStudentStatusScreen(
            adminId: authProvider.user?.id.trim().toUpperCase() ?? '',
            initialCategory: 'Registered',
            detailOnly: true,
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchDashboard,
          builder: (context, state) => TestBatchDashboard(
            openFeature: state.uri.queryParameters['open'],
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchRegistration,
          builder: (context, state) => TestBatchRegistrationScreen(
            rollNo: authProvider.user?.id.trim().toUpperCase() ?? '',
          ),
        ),
        GoRoute(
          path: AppRoutes.testBatchAcademicOverview,
          builder: (context, state) => const TestBatchAcademicOverviewScreen(),
        ),
        GoRoute(
          path: AppRoutes.testBatchMarks,
          builder: (context, state) => const TestBatchMarksScreen(),
        ),
        GoRoute(
          path: AppRoutes.testBatchAttendance,
          builder: (context, state) => const TestBatchAttendanceScreen(),
        ),
        GoRoute(path: AppRoutes.studentDashboard, builder: (context, state) => const StudentDashboard()),
        GoRoute(path: AppRoutes.studentAttendance, builder: (context, state) => const student_attendance.AttendanceScreen()),
        GoRoute(
          path: AppRoutes.studentMarks,
          builder: (context, state) => MarksScreen(
            rollNo: state.uri.queryParameters['roll'] ?? authProvider.user?.id ?? 'IA001',
          ),
        ),
        GoRoute(
          path: AppRoutes.studentTestSchedule,
          builder: (context, state) => TestScheduleScreen(
            rollNo: state.uri.queryParameters['roll'] ?? authProvider.user?.id ?? 'IA001',
          ),
        ),
        GoRoute(
          path: AppRoutes.studentFee,
          builder: (context, state) => FeeScreen(
            rollNo: state.uri.queryParameters['roll'] ?? authProvider.user?.id ?? 'IA001',
          ),
        ),
        GoRoute(path: AppRoutes.studentUsefulLinks, builder: (context, state) => const UsefulLinksScreen()),
        GoRoute(
          path: AppRoutes.studentRequestPdf,
          builder: (context, state) => RequestPdfScreen(
            rollNo: state.uri.queryParameters['roll'] ?? authProvider.user?.id ?? 'IA001',
          ),
        ),
      ],
      errorBuilder: (context, state) => Scaffold(
        body: Center(child: Text('404\n' + state.uri.toString(), textAlign: TextAlign.center)),
      ),
    );
  }
}
