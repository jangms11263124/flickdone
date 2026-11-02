"""Parent-provided execution context; separate from hashed BE request settings."""

from contextvars import ContextVar

deadline = ContextVar("analysis_deadline", default=None)
