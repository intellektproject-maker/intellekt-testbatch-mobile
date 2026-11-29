import 'package:dio/dio.dart';

import '../../core/api/api_client.dart';

class TestBatchRegistrationService {
  static final Dio _dio = ApiClient().dio;

  static Future<List<Map<String, dynamic>>> getTests(String rollNo) async {
    try {
      final response = await _dio.get(
        '/test-schedule/${Uri.encodeComponent(rollNo.trim().toUpperCase())}',
      );

      final data = response.data;
      if (data is! List) {
        throw Exception('Invalid test schedule response.');
      }

      return data.whereType<Map>().map((item) {
        final test = Map<String, dynamic>.from(item);
        return {
          ...test,
          'application_open_date': test['test_date'],
          'application_close_date': test['writing_allowed_till'] ?? test['registration_end_date'],
          'is_registered': test['is_registered'] == true,
          'registered_writing_date': test['writing_date'],
          'registered_slot_start': test['slot_start'],
          'registered_slot_end': test['slot_end'],
        };
      }).toList();
    } on DioException catch (e) {
      throw Exception(_message(e, 'Unable to load available Test Batch tests.'));
    }
  }

  static Future<Map<String, dynamic>> register({
    required String rollNo,
    required String testCode,
    required String writingDate,
    required String slotStart,
    required String slotEnd,
  }) async {
    try {
      final response = await _dio.post(
        '/test-batch/register-test-slot',
        data: {
          'roll_no': rollNo.trim().toUpperCase(),
          'test_code': testCode.trim().toUpperCase(),
          'writing_date': writingDate,
          'slot_start': slotStart,
          'slot_end': slotEnd,
        },
      );

      if (response.data is Map) {
        return Map<String, dynamic>.from(response.data);
      }

      throw Exception('Invalid registration response.');
    } on DioException catch (e) {
      throw Exception(_message(e, 'Unable to register for this test.'));
    }
  }

  static String _message(DioException error, String fallback) {
    final data = error.response?.data;
    if (data is Map && data['error'] != null) {
      return data['error'].toString();
    }
    return fallback;
  }
}
