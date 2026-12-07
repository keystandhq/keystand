import 'package:flutter_dotenv/flutter_dotenv.dart';

final maps = dotenv.env['MAPS_API_KEY'];
const sentry = String.fromEnvironment('SENTRY_DSN');
