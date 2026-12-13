"""Integraciones con servicios de terceros que NO son proveedores de IA (ADR-041).

Los proveedores de IA viven solo en ``app/llm/clients/providers/`` (regla #4b); acá va
lo que habla con otros servicios por HTTP plano (hoy, Google Calendar).
"""
