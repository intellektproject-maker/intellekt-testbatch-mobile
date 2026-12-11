# Push notifications setup

The isolated Test Batch app uses Firebase Cloud Messaging (FCM) for Android top-bar notifications. The backend also stores student and faculty notifications in the app notification centre.

## 1. Configure the new Firebase Android app

The Android package name in this repository is:

```text
com.example.intellekt_mobile
```

The repository's currently committed `android/app/google-services.json` belongs to the old Firebase project `intellekt-58d37`. It must be replaced for the new **INTELLEKT Test Batch** Firebase project; otherwise the phone registers tokens against a different Firebase project from the backend service account.

1. Open Firebase Console and select **INTELLEKT Test Batch**.
2. Open Project settings -> General -> Your apps.
3. Add an Android app using the exact package name `com.example.intellekt_mobile`. Do not add a different package name.
4. Download the new `google-services.json`.
5. Replace this repository file: `android/app/google-services.json`.
6. In Firebase Console -> Project settings -> Cloud Messaging, make sure Firebase Cloud Messaging is enabled.

Do not upload the service-account private key to Git or share it in chat. The Android `google-services.json` is app configuration; the Admin SDK private key is a secret.

## 2. Configure Firebase Admin on the Test Batch Railway service

The backend service account must come from the same **INTELLEKT Test Batch** Firebase project used in Step 1.

1. Firebase Console -> Project settings -> Service accounts -> Generate new private key.
2. Keep the downloaded JSON private.
3. In the **Test Batch backend service only** in Railway, configure one of these variables:
   - `FIREBASE_SERVICE_ACCOUNT_BASE64`: Base64 encoding of the complete service-account JSON; or
   - `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete service-account JSON as a single-line JSON string.

The backend supports either variable. Do not add the key to the production Railway project. If the Base64 variable has already been saved in the Test Batch service, do not generate or paste another value unless you are rotating the key.

For local testing, place the JSON in `server/.env` as `FIREBASE_SERVICE_ACCOUNT_JSON` and keep `.env` out of Git.

## 3. Rebuild and register Android devices

After replacing `google-services.json`, rebuild and install a fresh APK. Existing installs built with the old Firebase configuration must be replaced.

From the project folder:

```powershell
flutter clean
flutter pub get
flutter build apk --debug --dart-define=API_BASE_URL=https://intellekt-testbatch-mobile-production.up.railway.app
```

Install the new APK on the student, faculty and admin phones. Open the app, sign in, and allow Android notification permission when prompted. The app registers the FCM device token after login. Each user must sign in again after installing the APK so the backend stores a token for the new Firebase project.

The backend creates the Test Batch student device-token table automatically. Faculty device-token registration uses the Test Batch `faculty_device_tokens` table.

## 4. Test Batch notification behaviour

- A student with a registered test tomorrow receives a push reminder at **9:00 AM India time** today.
- A student registered for a test scheduled today receives a second, same-day push reminder at **9:00 AM India time**.
- All faculty members, plus admins **IG001 and IG002**, receive a push reminder at **9:00 AM India time** on the day registered students are writing a test.
- When faculty saves attendance, each affected student receives an immediate Present/Absent notification.
- When marks are first entered or updated, each affected student receives an immediate marks notification.
- When an approved attendance or marks edit is applied, the affected student receives an immediate updated-record notification.
- When a faculty member requests permission to edit attendance or marks, both admins receive an in-app notification and an FCM push notification.

The scheduled reminder worker uses the `Asia/Kolkata` time zone by default. You can override it in the Test Batch Railway service with `TEST_BATCH_NOTIFICATION_TIMEZONE`. It runs independently of the legacy notification worker and does not query legacy fees, enquiry, or notification-event tables.

Notifications appear in the Android notification shade when the app is in the background. When the app is open, the app displays a local notification. Push notifications are configured to remain in the notification shade until the user dismisses them; Android may still hide the brief heads-up banner automatically after a few seconds.

## 5. Verify the Test Batch backend

After deploying to the **Test Batch Railway service**, check its logs for:

```text
Firebase Cloud Messaging initialized
[Test Batch Reminder] Worker started; daily delivery window 09:00-09:04 Asia/Kolkata
```

If the log says push notifications are disabled, check the service-account variable. If the backend logs successful sends but a phone receives nothing, confirm the APK was rebuilt with the new project's `google-services.json`, notification permission is allowed, and the user signed in after installing that APK.

Test on Android phones, not in a desktop browser. Do not modify or deploy to production for this work.
